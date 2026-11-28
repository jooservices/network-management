// Package icmp sends one ICMP echo request over a raw socket and measures the round trip. It only reads: an echo request changes
// nothing on the device. A raw socket needs the NET_RAW capability (see docs/ops/install.md); without it Echo returns
// ErrPermission and nothing else is attempted.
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
	"time"
)

// ErrPermission means the process may not open a raw ICMP socket: the container or the process lacks NET_RAW.
var ErrPermission = errors.New("a raw ICMP socket needs the NET_RAW capability")

// ErrTimeout means no matching echo reply arrived in time.
var ErrTimeout = errors.New("no ICMP echo reply")

const (
	echoRequestV4 = 8
	echoReplyV4   = 0
	echoRequestV6 = 128
	echoReplyV6   = 129
	headerLen     = 8
)

// payload is sent with every request; its content has no meaning.
var payload = []byte("netmgmt-diag")

// Pinger sends echo requests. The zero value uses real raw sockets and the real clock; tests replace Listen and Now.
type Pinger struct {
	// Listen opens the packet connection; it defaults to net.ListenPacket.
	Listen func(network, address string) (net.PacketConn, error)
	// Now defaults to time.Now.
	Now func() time.Time
}

// Echo sends one echo request to addr and returns the round-trip time of the matching reply.
func (p Pinger) Echo(ctx context.Context, addr netip.Addr, timeout time.Duration) (time.Duration, error) {
	listen, now := p.Listen, p.Now
	if listen == nil {
		listen = net.ListenPacket
	}
	if now == nil {
		now = time.Now
	}
	addr = addr.Unmap()
	v6 := addr.Is6()
	network, local := "ip4:icmp", "0.0.0.0"
	if v6 {
		network, local = "ip6:ipv6-icmp", "::"
	}
	conn, err := listen(network, local)
	if err != nil {
		if errors.Is(err, syscall.EPERM) || errors.Is(err, syscall.EACCES) {
			return 0, ErrPermission
		}
		return 0, fmt.Errorf("open ICMP socket: %w", err)
	}
	defer func() { _ = conn.Close() }()

	deadline := now().Add(timeout)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	if err := conn.SetDeadline(deadline); err != nil {
		return 0, err
	}
	id, seq := uint16(os.Getpid()), uint16(1) // #nosec G115 -- the low 16 bits of the pid are the echo identifier
	start := now()
	if _, err := conn.WriteTo(marshalEcho(v6, id, seq), &net.IPAddr{IP: addr.AsSlice(), Zone: addr.Zone()}); err != nil {
		return 0, fmt.Errorf("send ICMP echo: %w", err)
	}
	return readReply(ctx, conn, v6, addr, id, seq, start, now)
}

// readReply waits for the echo reply that answers our request; replies to other requests and other hosts are skipped.
func readReply(ctx context.Context, conn net.PacketConn, v6 bool, addr netip.Addr, id, seq uint16, start time.Time, now func() time.Time) (time.Duration, error) {
	buf := make([]byte, 1500)
	for {
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		n, from, err := conn.ReadFrom(buf)
		if err != nil {
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				return 0, ErrTimeout
			}
			return 0, fmt.Errorf("read ICMP reply: %w", err)
		}
		if peer, ok := from.(*net.IPAddr); ok && sameHost(peer, addr) && isReply(v6, buf[:n], id, seq) {
			return now().Sub(start), nil
		}
	}
}

func sameHost(peer *net.IPAddr, addr netip.Addr) bool {
	got, ok := netip.AddrFromSlice(peer.IP)
	return ok && got.Unmap() == addr.WithZone("")
}

// marshalEcho builds an echo request: type, code, checksum, identifier, sequence, payload. For ICMPv6 the kernel fills the
// checksum of a raw socket, so it stays zero there.
func marshalEcho(v6 bool, id, seq uint16) []byte {
	b := make([]byte, headerLen+len(payload))
	b[0] = echoRequestV4
	if v6 {
		b[0] = echoRequestV6
	}
	binary.BigEndian.PutUint16(b[4:], id)
	binary.BigEndian.PutUint16(b[6:], seq)
	copy(b[headerLen:], payload)
	if !v6 {
		binary.BigEndian.PutUint16(b[2:], checksum(b))
	}
	return b
}

// isReply reports whether b is the echo reply to the request with this identifier and sequence.
func isReply(v6 bool, b []byte, id, seq uint16) bool {
	want := byte(echoReplyV4)
	if v6 {
		want = echoReplyV6
	}
	return len(b) >= headerLen && b[0] == want && b[1] == 0 &&
		binary.BigEndian.Uint16(b[4:]) == id && binary.BigEndian.Uint16(b[6:]) == seq
}

// checksum is the Internet checksum (RFC 1071) of b.
func checksum(b []byte) uint16 {
	var sum uint32
	for i := 0; i+1 < len(b); i += 2 {
		sum += uint32(b[i])<<8 | uint32(b[i+1])
	}
	if len(b)%2 == 1 {
		sum += uint32(b[len(b)-1]) << 8
	}
	for sum>>16 != 0 {
		sum = sum&0xffff + sum>>16
	}
	return ^uint16(sum)
}
