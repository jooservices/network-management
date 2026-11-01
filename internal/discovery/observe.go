package discovery

import (
	"bufio"
	"context"
	"crypto/tls"
	"io"
	"net"
	"net/http"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jooservices/network-management/internal/discovery/fingerprint"
)

// LabObserver returns observations keyed by IP. Tests and the simulated lab use it.
type LabObserver struct {
	mu sync.Mutex
	by map[string]fingerprint.Observation
}

// NewLabObserver returns an empty lab observer.
func NewLabObserver() *LabObserver {
	return &LabObserver{by: map[string]fingerprint.Observation{}}
}

// Set stores the observation returned for an address.
func (l *LabObserver) Set(ip string, o fingerprint.Observation) {
	l.mu.Lock()
	o.IP = ip
	l.by[ip] = o
	l.mu.Unlock()
}

// Observe implements Observer.
func (l *LabObserver) Observe(_ context.Context, ip string) (fingerprint.Observation, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	o := l.by[ip]
	o.IP = ip
	if o.OpenPorts != nil {
		o.OpenPorts = append([]int(nil), o.OpenPorts...)
	}
	return o, nil
}

// LabNeighbours returns a fixed neighbour table.
type LabNeighbours struct {
	mu   sync.Mutex
	rows []Neighbour
}

// NewLabNeighbours returns a lab table, copied from rows.
func NewLabNeighbours(rows []Neighbour) *LabNeighbours {
	return &LabNeighbours{rows: append([]Neighbour(nil), rows...)}
}

// Set replaces the table.
func (l *LabNeighbours) Set(rows []Neighbour) {
	l.mu.Lock()
	l.rows = append([]Neighbour(nil), rows...)
	l.mu.Unlock()
}

// Table implements Neighbours.
func (l *LabNeighbours) Table(context.Context) ([]Neighbour, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]Neighbour(nil), l.rows...), nil
}

// LinuxNeighbours reads the kernel neighbour table with `ip neigh`. It needs no extra capability beyond what the OS already allows.
type LinuxNeighbours struct{}

var neighMAC = regexp.MustCompile(`(?i)^(\S+)\s+.*\slladdr\s+([0-9a-f:]{17})`)

// Table implements Neighbours.
func (LinuxNeighbours) Table(ctx context.Context) ([]Neighbour, error) {
	out, err := exec.CommandContext(ctx, "ip", "-4", "neigh", "show").Output()
	if err != nil {
		return nil, err
	}
	var rows []Neighbour
	for _, line := range strings.Split(string(out), "\n") {
		m := neighMAC.FindStringSubmatch(strings.TrimSpace(line))
		if m == nil {
			continue
		}
		rows = append(rows, Neighbour{IP: m[1], MAC: strings.ToLower(m[2])})
	}
	return rows, nil
}

// SNMPClient is the identification hook for SNMP. Version 1 has no client: the lab observer supplies SNMP fields.
type SNMPClient interface {
	Identify(ctx context.Context, ip string) (fingerprint.Observation, error)
}

// NetObserver reads an HTTP title and an SSH banner. SNMP stays empty until a client is set.
type NetObserver struct {
	SNMP    SNMPClient
	Timeout time.Duration
}

var titleRE = regexp.MustCompile(`(?is)<title[^>]*>([^<]{1,200})`)

// Observe implements Observer. It never returns an error for a host that simply does not answer.
func (n NetObserver) Observe(ctx context.Context, ip string) (fingerprint.Observation, error) {
	o := fingerprint.Observation{IP: ip}
	to := n.Timeout
	if to <= 0 {
		to = 2 * time.Second
	}
	if n.SNMP != nil {
		if got, err := n.SNMP.Identify(ctx, ip); err == nil {
			o = got
			o.IP = ip
		}
	}
	if title := httpTitle(ctx, ip, to); title != "" && o.HTTPTitle == "" {
		o.HTTPTitle = title
	}
	if banner := sshBanner(ctx, ip, to); banner != "" && o.SSHBanner == "" {
		o.SSHBanner = banner
	}
	return o, nil
}

func httpTitle(ctx context.Context, ip string, to time.Duration) string {
	cctx, cancel := context.WithTimeout(ctx, to)
	defer cancel()
	client := &http.Client{Timeout: to, Transport: &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true}}} // #nosec G402 -- identification only, devices use private certificates
	for _, scheme := range []string{"http", "https"} {
		req, err := http.NewRequestWithContext(cctx, http.MethodGet, scheme+"://"+ip+"/", nil)
		if err != nil {
			continue
		}
		res, err := client.Do(req)
		if err != nil {
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
		res.Body.Close()
		if m := titleRE.FindSubmatch(body); m != nil {
			return strings.TrimSpace(string(m[1]))
		}
	}
	return ""
}

func sshBanner(ctx context.Context, ip string, to time.Duration) string {
	cctx, cancel := context.WithTimeout(ctx, to)
	defer cancel()
	var d net.Dialer
	c, err := d.DialContext(cctx, "tcp", net.JoinHostPort(ip, "22"))
	if err != nil {
		return ""
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(to))
	line, _ := bufio.NewReader(io.LimitReader(c, 256)).ReadString('\n')
	return strings.TrimSpace(line)
}
