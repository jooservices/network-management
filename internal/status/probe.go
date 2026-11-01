package status

import (
	"context"
	"net"
	"os/exec"
	"regexp"
	"strconv"
	"sync"
	"time"

	"github.com/jooservices/network-management/internal/status/state"
)

// Probe asks one question of one address. The checker only reads; it never changes a device.
type Probe struct {
	Kind string // icmp or tcp
	Addr string
	Port int
}

// Result is the answer to a Probe.
type Result struct {
	OK      bool
	Latency time.Duration
	Reason  string // a state reason code when not OK
}

// Prober runs probes. The real one talks to the network; the lab one answers from a table so the whole product can run offline.
type Prober interface {
	Probe(ctx context.Context, p Probe) Result
}

// NetProber probes the real network: TCP by connecting, ICMP through the system ping command.
type NetProber struct{ Timeout time.Duration }

var pingTime = regexp.MustCompile(`time[=<]([0-9.]+) ?ms`)

// Probe implements Prober.
func (n NetProber) Probe(ctx context.Context, p Probe) Result {
	to := n.Timeout
	if to == 0 {
		to = 2 * time.Second
	}
	switch p.Kind {
	case "tcp":
		start := time.Now()
		d := net.Dialer{Timeout: to}
		c, err := d.DialContext(ctx, "tcp", net.JoinHostPort(p.Addr, strconv.Itoa(p.Port)))
		if err != nil {
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				return Result{Reason: state.TCPTimeout}
			}
			return Result{Reason: state.TCPRefused}
		}
		_ = c.Close()
		return Result{OK: true, Latency: time.Since(start)}
	case "icmp":
		if net.ParseIP(p.Addr) == nil { // never hand anything but an address to the command
			return Result{Reason: state.ICMPTimeout}
		}
		cctx, cancel := context.WithTimeout(ctx, to+time.Second)
		defer cancel()
		out, err := exec.CommandContext(cctx, "ping", "-c", "1", "-W", strconv.Itoa(int(to.Seconds())), p.Addr).Output() // #nosec G204 -- address validated above
		if err != nil {
			return Result{Reason: state.ICMPTimeout}
		}
		r := Result{OK: true}
		if m := pingTime.FindSubmatch(out); m != nil {
			if ms, err := strconv.ParseFloat(string(m[1]), 64); err == nil {
				r.Latency = time.Duration(ms * float64(time.Millisecond))
			}
		}
		return r
	}
	return Result{Reason: state.CheckerDisabled}
}

// LabProber answers from a table keyed by address: the simulated lab and the tests use it.
type LabProber struct {
	mu    sync.Mutex
	down  map[string]bool // address -> ICMP gets no reply
	slow  map[string]time.Duration
	ports map[string]bool // "addr:port" -> closed
}

// NewLab returns a lab where everything answers quickly.
func NewLab() *LabProber {
	return &LabProber{down: map[string]bool{}, slow: map[string]time.Duration{}, ports: map[string]bool{}}
}

// SetDown makes an address stop (or start) answering pings and TCP.
func (l *LabProber) SetDown(addr string, down bool) { l.mu.Lock(); l.down[addr] = down; l.mu.Unlock() }

// SetLatency sets the ping round trip of an address.
func (l *LabProber) SetLatency(addr string, d time.Duration) {
	l.mu.Lock()
	l.slow[addr] = d
	l.mu.Unlock()
}

// ClosePort makes one TCP port refuse connections.
func (l *LabProber) ClosePort(addr string, port int, closed bool) {
	l.mu.Lock()
	l.ports[addr+":"+strconv.Itoa(port)] = closed
	l.mu.Unlock()
}

// Probe implements Prober.
func (l *LabProber) Probe(_ context.Context, p Probe) Result {
	l.mu.Lock()
	defer l.mu.Unlock()
	lat := l.slow[p.Addr]
	if lat == 0 {
		lat = 3 * time.Millisecond
	}
	switch p.Kind {
	case "icmp":
		if l.down[p.Addr] {
			return Result{Reason: state.ICMPTimeout}
		}
		return Result{OK: true, Latency: lat}
	case "tcp":
		if l.down[p.Addr] {
			return Result{Reason: state.TCPTimeout}
		}
		if l.ports[p.Addr+":"+strconv.Itoa(p.Port)] {
			return Result{Reason: state.TCPRefused}
		}
		return Result{OK: true, Latency: lat}
	}
	return Result{Reason: state.CheckerDisabled}
}
