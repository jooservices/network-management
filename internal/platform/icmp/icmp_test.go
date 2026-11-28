package icmp

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"syscall"
	"testing"
	"time"
)

// fakeConn is a packet connection that answers like a network: it records what was sent and replays a script of replies.
type fakeConn struct {
	sent        []byte
	sentTo      net.Addr
	replies     []reply
	writeErr    error
	deadlineErr error
	deadline    time.Time
	closed      bool
}

type reply struct {
	from net.Addr
	data []byte
	err  error
}

func (c *fakeConn) ReadFrom(b []byte) (int, net.Addr, error) {
	if len(c.replies) == 0 {
		return 0, nil, timeoutError{}
	}
	r := c.replies[0]
	c.replies = c.replies[1:]
	if r.err != nil {
		return 0, nil, r.err
	}
	return copy(b, r.data), r.from, nil
}

func (c *fakeConn) WriteTo(b []byte, to net.Addr) (int, error) {
	if c.writeErr != nil {
		return 0, c.writeErr
	}
	c.sent, c.sentTo = append([]byte(nil), b...), to
	return len(b), nil
}

func (c *fakeConn) Close() error                     { c.closed = true; return nil }
func (c *fakeConn) LocalAddr() net.Addr              { return &net.IPAddr{} }
func (c *fakeConn) SetDeadline(t time.Time) error    { c.deadline = t; return c.deadlineErr }
func (c *fakeConn) SetReadDeadline(time.Time) error  { return nil }
func (c *fakeConn) SetWriteDeadline(time.Time) error { return nil }

type timeoutError struct{}

func (timeoutError) Error() string   { return "i/o timeout" }
func (timeoutError) Timeout() bool   { return true }
func (timeoutError) Temporary() bool { return true }

// echoReply turns a request into the reply a host would send: same identifier, sequence and payload.
func echoReply(request []byte, v6 bool) []byte {
	r := append([]byte(nil), request...)
	r[0] = echoReplyV4
	if v6 {
		r[0] = echoReplyV6
	}
	return r
}

// clock moves 5 ms each time it is read. Echo reads it for the deadline, at the send and at the reply, so a round trip is 5 ms.
func clock() func() time.Time {
	t := time.Unix(1_700_000_000, 0)
	return func() time.Time { t = t.Add(5 * time.Millisecond); return t }
}

func pingerWith(c *fakeConn) Pinger {
	return Pinger{Listen: func(string, string) (net.PacketConn, error) { return c, nil }, Now: clock()}
}

func TestChecksumOfAValidPacketIsZero(t *testing.T) {
	for _, n := range []int{0, 1, 5, 12, 33} {
		b := make([]byte, 8+n)
		b[0] = echoRequestV4
		for i := 8; i < len(b); i++ {
			b[i] = byte(i * 7)
		}
		binary.BigEndian.PutUint16(b[2:], checksum(b))
		if got := checksum(b); got != 0 {
			t.Errorf("payload %d bytes: a packet that carries its own checksum sums to zero, got %#x", n, got)
		}
	}
	// RFC 1071 section 3 example
	if got := checksum([]byte{0x00, 0x01, 0xf2, 0x03, 0xf4, 0xf5, 0xf6, 0xf7}); got != 0x220d {
		t.Errorf("RFC 1071 example: want 0x220d got %#x", got)
	}
}

func TestMarshalEchoBuildsTheRequest(t *testing.T) {
	v4 := marshalEcho(false, 0x1234, 7)
	if v4[0] != 8 || v4[1] != 0 || binary.BigEndian.Uint16(v4[4:]) != 0x1234 || binary.BigEndian.Uint16(v4[6:]) != 7 || checksum(v4) != 0 {
		t.Fatalf("IPv4 request: % x", v4)
	}
	v6 := marshalEcho(true, 1, 2)
	if v6[0] != 128 || v6[2] != 0 || v6[3] != 0 {
		t.Fatalf("IPv6 request leaves the checksum to the kernel: % x", v6)
	}
	if string(v4[headerLen:]) != string(payload) {
		t.Fatal("the payload is carried")
	}
}

func TestIsReplyChecksTypeCodeIdentifierAndSequence(t *testing.T) {
	good := echoReply(marshalEcho(false, 9, 1), false)
	if !isReply(false, good, 9, 1) {
		t.Fatal("the matching reply is accepted")
	}
	for name, b := range map[string][]byte{
		"too short":     good[:4],
		"a request":     marshalEcho(false, 9, 1),
		"another id":    echoReply(marshalEcho(false, 8, 1), false),
		"another seq":   echoReply(marshalEcho(false, 9, 2), false),
		"a code":        append([]byte{0, 3}, good[2:]...),
		"an IPv6 reply": echoReply(marshalEcho(true, 9, 1), true),
	} {
		if isReply(false, b, 9, 1) {
			t.Errorf("%s must not be accepted", name)
		}
	}
	if !isReply(true, echoReply(marshalEcho(true, 9, 1), true), 9, 1) {
		t.Fatal("an ICMPv6 reply is type 129")
	}
}

func TestEchoReturnsTheRoundTripOfTheMatchingReply(t *testing.T) {
	addr := netip.MustParseAddr("192.0.2.10")
	other := netip.MustParseAddr("192.0.2.99")
	c := &fakeConn{}
	p := pingerWith(c)
	id := uint16(os.Getpid())
	c.replies = []reply{
		{from: &net.IPAddr{IP: other.AsSlice()}, data: echoReply(marshalEcho(false, id, 1), false)}, // another host
		{from: &net.IPAddr{IP: addr.AsSlice()}, data: echoReply(marshalEcho(false, id, 2), false)},  // another request
		{from: &net.UDPAddr{IP: addr.AsSlice()}, data: echoReply(marshalEcho(false, id, 1), false)}, // not an IP address
		{from: &net.IPAddr{IP: addr.AsSlice()}, data: echoReply(marshalEcho(false, id, 1), false)},  // ours
	}
	rtt, err := p.Echo(context.Background(), addr, time.Second)
	if err != nil || rtt != 5*time.Millisecond {
		t.Fatalf("want the time between the send and the matching reply (one 5 ms step of the fake clock): %v %v", rtt, err)
	}
	if !c.closed {
		t.Fatal("the socket must be closed")
	}
	if to, _ := c.sentTo.(*net.IPAddr); to == nil || !to.IP.Equal(addr.AsSlice()) || c.sent[0] != echoRequestV4 {
		t.Fatalf("the request goes to the address: %v % x", c.sentTo, c.sent)
	}
}

func TestEchoOverIPv6AndWithAMappedAddress(t *testing.T) {
	v6 := netip.MustParseAddr("2001:db8::1")
	c := &fakeConn{}
	id := uint16(os.Getpid())
	c.replies = []reply{{from: &net.IPAddr{IP: v6.AsSlice()}, data: echoReply(marshalEcho(true, id, 1), true)}}
	var network string
	p := Pinger{Listen: func(n, _ string) (net.PacketConn, error) { network = n; return c, nil }, Now: clock()}
	if _, err := p.Echo(context.Background(), v6, time.Second); err != nil || network != "ip6:ipv6-icmp" || c.sent[0] != echoRequestV6 {
		t.Fatalf("IPv6: %v network %q type %d", err, network, c.sent[0])
	}

	mapped := netip.MustParseAddr("::ffff:192.0.2.7")
	c4 := &fakeConn{replies: []reply{{from: &net.IPAddr{IP: net.ParseIP("192.0.2.7")}, data: echoReply(marshalEcho(false, id, 1), false)}}}
	p4 := Pinger{Listen: func(n, _ string) (net.PacketConn, error) { network = n; return c4, nil }, Now: clock()}
	if _, err := p4.Echo(context.Background(), mapped, time.Second); err != nil || network != "ip4:icmp" {
		t.Fatalf("a mapped address is sent as IPv4: %v %q", err, network)
	}
}

func TestEchoTimesOutWithoutAReply(t *testing.T) {
	c := &fakeConn{}
	if _, err := pingerWith(c).Echo(context.Background(), netip.MustParseAddr("192.0.2.1"), time.Second); !errors.Is(err, ErrTimeout) {
		t.Fatalf("want ErrTimeout, got %v", err)
	}
}

func TestEchoUsesTheEarlierOfTheTimeoutAndTheContextDeadline(t *testing.T) {
	c := &fakeConn{}
	ctx, cancel := context.WithDeadline(context.Background(), time.Unix(1_700_000_000, 0).Add(2*time.Millisecond))
	defer cancel()
	_, _ = pingerWith(c).Echo(ctx, netip.MustParseAddr("192.0.2.1"), time.Hour)
	if !c.deadline.Equal(time.Unix(1_700_000_000, 0).Add(2 * time.Millisecond)) {
		t.Fatalf("the context deadline wins: %v", c.deadline)
	}
}

func TestEchoStopsWhenTheContextIsCancelled(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := pingerWith(&fakeConn{}).Echo(ctx, netip.MustParseAddr("192.0.2.1"), time.Second); !errors.Is(err, context.Canceled) {
		t.Fatalf("want context.Canceled, got %v", err)
	}
}

func TestEchoFailures(t *testing.T) {
	addr := netip.MustParseAddr("192.0.2.1")
	listenWith := func(err error) Pinger {
		return Pinger{Listen: func(string, string) (net.PacketConn, error) { return nil, err }, Now: clock()}
	}
	for name, err := range map[string]error{
		"EPERM":                  syscall.EPERM,
		"EACCES":                 syscall.EACCES,
		"wrapped in a net error": &net.OpError{Op: "listen", Err: os.NewSyscallError("socket", syscall.EPERM)},
		"wrapped with fmt":       fmt.Errorf("listen: %w", syscall.EACCES),
	} {
		if _, got := listenWith(err).Echo(context.Background(), addr, time.Second); !errors.Is(got, ErrPermission) {
			t.Errorf("%s must be ErrPermission, got %v", name, got)
		}
	}
	if _, got := listenWith(errors.New("network down")).Echo(context.Background(), addr, time.Second); got == nil || errors.Is(got, ErrPermission) {
		t.Errorf("another listen error is reported as it is: %v", got)
	}
	if _, got := pingerWith(&fakeConn{deadlineErr: errors.New("no deadline")}).Echo(context.Background(), addr, time.Second); got == nil {
		t.Error("a deadline error is reported")
	}
	if _, got := pingerWith(&fakeConn{writeErr: errors.New("unreachable")}).Echo(context.Background(), addr, time.Second); got == nil || errors.Is(got, ErrTimeout) {
		t.Errorf("a send error is reported: %v", got)
	}
	if _, got := pingerWith(&fakeConn{replies: []reply{{err: errors.New("broken")}}}).Echo(context.Background(), addr, time.Second); got == nil || errors.Is(got, ErrTimeout) {
		t.Errorf("a read error is reported: %v", got)
	}
}

// Without NET_RAW (a developer machine, a CI runner) a real raw socket is refused and the test is skipped; the container test of
// JOONETM-306 runs it with the capability.
func TestARealEchoToTheLoopback(t *testing.T) {
	rtt, err := Pinger{}.Echo(context.Background(), netip.MustParseAddr("127.0.0.1"), 2*time.Second)
	if errors.Is(err, ErrPermission) {
		t.Skip("no NET_RAW capability on this machine")
	}
	if err != nil || rtt <= 0 {
		t.Fatalf("loopback echo: %v %v", rtt, err)
	}
}
