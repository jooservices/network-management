package discovery

import (
	"context"
	"net"
	"sort"
	"sync"
	"time"

	"github.com/jooservices/network-management/internal/discovery/fingerprint"
	"github.com/jooservices/network-management/internal/status"
)

// foundHost is one address of a sweep. Alive is set when any method answered.
type foundHost struct {
	IP           string
	MAC          string
	RTT          time.Duration
	Methods      []string
	OpenPorts    []int
	Obs          fingerprint.Observation
	Alive        bool
	ICMPFailed   bool
	Unprivileged bool
}

func (s *Service) proberFor(timeout time.Duration) status.Prober {
	switch s.prober.(type) {
	case status.NetProber:
		return status.NetProber{Timeout: timeout}
	default:
		return s.prober
	}
}

var (
	icmpOnce sync.Once
	icmpYes  bool
)

// icmpPrivileged reports whether this process can open a raw ICMP socket.
// Without CAP_NET_RAW the sweep still runs; the scan log says so.
func icmpPrivileged() bool {
	icmpOnce.Do(func() {
		c, err := net.ListenPacket("ip4:icmp", "0.0.0.0")
		if err == nil {
			icmpYes = true
			_ = c.Close()
		}
	})
	return icmpYes
}

// sweep probes every address of the target that is not excluded. Nothing outside that set is contacted.
func (s *Service) sweep(ctx context.Context, t *Target, globalConc, globalPPS int) ([]foundHost, []string, error) {
	ips, err := addresses(t.CIDRs, t.Excludes)
	if err != nil {
		return nil, nil, err
	}
	allowed := map[string]bool{}
	for _, ip := range ips {
		allowed[ip] = true
	}
	var warnings []string
	unpriv := false
	if t.Methods.ICMP && !icmpPrivileged() {
		unpriv = true
		warnings = append(warnings, "ICMP without CAP_NET_RAW: using unprivileged mode")
	}
	if t.Methods.SNMP {
		warnings = append(warnings, "SNMP discovery is not available in this build; the SNMP stage was skipped.")
	}
	ports := append([]int(nil), t.TCPPorts...)
	if len(ports) == 0 {
		ports = append([]int(nil), DefaultPorts...)
	}
	sort.Ints(ports)
	prober := s.proberFor(time.Duration(t.TimeoutMS) * time.Millisecond)
	localGap := gapFor(t.PacketsPerSecond)
	globalGap := gapFor(globalPPS)
	if globalConc < 1 {
		globalConc = 256
	}
	localMax := t.MaxConcurrent
	if localMax < 1 {
		localMax = 64
	}
	if localMax > globalConc {
		localMax = globalConc
	}
	limit := newLimit()
	var paceLocal pace
	var wg sync.WaitGroup
	out := make(chan foundHost, len(ips))
	for _, ip := range ips {
		if ctx.Err() != nil {
			break
		}
		wg.Add(1)
		go func(ip string) {
			defer wg.Done()
			out <- s.probeHost(ctx, t, prober, limit, &paceLocal, localGap, globalGap, localMax, globalConc, ip, ports, unpriv)
		}(ip)
	}
	wg.Wait()
	close(out)
	byIP := map[string]foundHost{}
	var order []string
	for h := range out {
		byIP[h.IP] = h
		order = append(order, h.IP)
	}
	if t.Methods.ARP && ctx.Err() == nil {
		rows, nerr := s.neighbours.Table(ctx)
		if nerr != nil {
			warnings = append(warnings, "The neighbour table could not be read.")
		} else {
			for _, row := range rows {
				if !allowed[row.IP] {
					continue // an address outside the target, or on the exclude list, is never learned
				}
				mac := normalMAC(row.MAC)
				if mac == "" {
					continue
				}
				h, ok := byIP[row.IP]
				if !ok {
					h = foundHost{IP: row.IP}
					order = append(order, row.IP)
				}
				h.MAC = mac
				h.Alive = true
				h.Methods = append(h.Methods, "arp_local")
				byIP[row.IP] = h
			}
		}
	}
	hosts := make([]foundHost, 0, len(order))
	for _, ip := range order {
		h := byIP[ip]
		if h.Alive {
			hosts = append(hosts, h)
		}
	}
	if ctx.Err() == nil {
		s.observeAll(ctx, t, hosts)
	}
	return hosts, warnings, nil
}

func (s *Service) probeHost(ctx context.Context, t *Target, prober status.Prober, limit *concLimit, paceLocal *pace, localGap, globalGap time.Duration, localMax, globalMax int, ip string, ports []int, unpriv bool) foundHost {
	h := foundHost{IP: ip}
	if ctx.Err() != nil {
		return h
	}
	send := func(kind string, port int) (status.Result, bool) {
		if err := s.acquireProbe(ctx, limit, localMax, globalMax); err != nil {
			return status.Result{}, false
		}
		defer s.releaseProbe(limit)
		if err := s.waitSend(ctx, paceLocal, localGap, globalGap); err != nil {
			return status.Result{}, false
		}
		return prober.Probe(ctx, status.Probe{Kind: kind, Addr: ip, Port: port}), true
	}
	if t.Methods.ICMP {
		ok := false
		var last status.Result
		for try := 0; try <= t.ICMPRetries; try++ {
			res, sent := send("icmp", 0)
			if !sent {
				return h
			}
			last = res
			if res.OK {
				ok = true
				break
			}
		}
		if ok {
			h.Alive = true
			h.Methods = append(h.Methods, "icmp")
			h.RTT = last.Latency
		} else {
			h.ICMPFailed = true
			h.Unprivileged = unpriv
		}
	}
	if t.Methods.TCP {
		for _, port := range ports {
			res, sent := send("tcp", port)
			if !sent {
				return h
			}
			if res.OK {
				h.Alive = true
				h.Methods = append(h.Methods, "tcp:"+itoa(port))
				h.OpenPorts = append(h.OpenPorts, port)
				if h.RTT == 0 {
					h.RTT = res.Latency
				}
			}
		}
	}
	return h
}

func (s *Service) observeAll(ctx context.Context, t *Target, hosts []foundHost) {
	for i := range hosts {
		if ctx.Err() != nil {
			return
		}
		obs, err := s.observer.Observe(ctx, hosts[i].IP)
		if err != nil {
			obs = fingerprint.Observation{}
		}
		if !t.Methods.HTTP {
			obs.HTTPTitle = ""
		}
		if !t.Methods.SSH {
			obs.SSHBanner = ""
		}
		if !t.Methods.SNMP {
			obs.SysName, obs.SysObjectID, obs.SysDescr = "", "", ""
			obs.LLDP, obs.EntityModel, obs.Serial, obs.Firmware = "", "", "", ""
		}
		obs.IP = hosts[i].IP
		if hosts[i].MAC != "" {
			obs.MAC = hosts[i].MAC
		} else if mac := normalMAC(obs.MAC); mac != "" {
			hosts[i].MAC = mac
			obs.MAC = mac
		}
		seen := map[int]bool{}
		var ports []int
		for _, p := range append(append([]int{}, hosts[i].OpenPorts...), obs.OpenPorts...) {
			if p < 1 || p > 65535 || seen[p] {
				continue
			}
			seen[p] = true
			ports = append(ports, p)
		}
		sort.Ints(ports)
		obs.OpenPorts = ports
		hosts[i].OpenPorts = ports
		hosts[i].Obs = obs
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [8]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}
