package discovery

import (
	"fmt"
	"net"
	"net/netip"
	"strings"
)

const maxAddresses = 65536

// parseNet accepts an IPv4 CIDR, an IPv4 address, or one explicit IPv6 address. IPv6 prefixes are rejected.
func parseNet(s string) (netip.Prefix, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return netip.Prefix{}, fmt.Errorf("empty")
	}
	if strings.Contains(s, "/") {
		p, err := netip.ParsePrefix(s)
		if err != nil {
			return netip.Prefix{}, err
		}
		p = p.Masked()
		if p.Addr().Is4() {
			if p.Bits() < 16 {
				return netip.Prefix{}, fmt.Errorf("use a prefix of /16 or longer")
			}
			return p, nil
		}
		if p.Bits() != 128 {
			return netip.Prefix{}, fmt.Errorf("IPv6 is limited to single addresses in this version")
		}
		return p, nil
	}
	a, err := netip.ParseAddr(s)
	if err != nil {
		return netip.Prefix{}, err
	}
	bits := 32
	if a.Is6() {
		bits = 128
	}
	return netip.PrefixFrom(a, bits), nil
}

func canonical(p netip.Prefix) string {
	if p.Bits() == p.Addr().BitLen() {
		return p.Addr().String()
	}
	return p.String()
}

// expand lists the host addresses of a prefix. IPv4 network and broadcast addresses are skipped for prefixes of /30 and shorter.
func expand(p netip.Prefix) ([]netip.Addr, error) {
	p = p.Masked()
	if !p.Addr().Is4() {
		return []netip.Addr{p.Addr()}, nil
	}
	bits := p.Bits()
	n := 1 << (32 - bits)
	if n > maxAddresses {
		return nil, fmt.Errorf("that network has more than %d addresses", maxAddresses)
	}
	out := make([]netip.Addr, 0, n)
	a := p.Addr()
	for i := 0; i < n; i++ {
		skip := bits <= 30 && (i == 0 || i == n-1)
		if !skip && a.IsValid() && !a.IsMulticast() && !a.IsUnspecified() {
			out = append(out, a)
		}
		a = a.Next()
	}
	return out, nil
}

type netList struct {
	prefixes []netip.Prefix
}

func compileNets(cidrs []string) (netList, error) {
	var n netList
	seen := map[string]bool{}
	for _, c := range cidrs {
		p, err := parseNet(c)
		if err != nil {
			return n, fmt.Errorf("%s: %w", c, err)
		}
		key := p.String()
		if seen[key] {
			continue
		}
		seen[key] = true
		n.prefixes = append(n.prefixes, p)
	}
	return n, nil
}

func (n netList) contains(a netip.Addr) bool {
	for _, p := range n.prefixes {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

// addresses is every host of the CIDRs that is not on the exclude list, in order.
func addresses(cidrs, excludes []string) ([]string, error) {
	in, err := compileNets(cidrs)
	if err != nil {
		return nil, err
	}
	outN, err := compileNets(excludes)
	if err != nil {
		return nil, err
	}
	var ips []string
	seen := map[string]bool{}
	for _, p := range in.prefixes {
		list, err := expand(p)
		if err != nil {
			return nil, err
		}
		for _, a := range list {
			if outN.contains(a) || seen[a.String()] {
				continue
			}
			seen[a.String()] = true
			ips = append(ips, a.String())
		}
	}
	if len(ips) > maxAddresses {
		return nil, fmt.Errorf("a target can cover at most %d addresses", maxAddresses)
	}
	return ips, nil
}

// covers reports whether the target prefix contains the whole subnet.
func covers(target, subnet netip.Prefix) bool {
	target, subnet = target.Masked(), subnet.Masked()
	return target.Contains(subnet.Addr()) && target.Bits() <= subnet.Bits()
}

// normalMAC returns a lower-case aa:bb:cc:dd:ee:ff address, or "" when s is not a MAC.
func normalMAC(s string) string {
	hw, err := net.ParseMAC(strings.TrimSpace(s))
	if err != nil {
		return ""
	}
	return hw.String()
}

// LocalV4CIDRs returns non-loopback, non-link-local IPv4 networks configured on this machine.
func LocalV4CIDRs() []string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	for _, ifi := range ifaces {
		if ifi.Flags&net.FlagLoopback != 0 || ifi.Flags&net.FlagUp == 0 {
			continue
		}
		addrs, err := ifi.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipnet, ok := a.(*net.IPNet)
			ip := ipnet.IP.To4()
			if !ok || ip == nil || ip.IsLoopback() || ip.IsLinkLocalUnicast() {
				continue
			}
			ones, _ := ipnet.Mask.Size()
			if ones <= 0 || ones > 32 {
				continue
			}
			p := netip.PrefixFrom(netip.AddrFrom4([4]byte{ip[0], ip[1], ip[2], ip[3]}), ones).Masked()
			if p.Bits() < 16 { // suggestions stay inside the same limit as targets
				continue
			}
			s := p.String()
			if !seen[s] {
				seen[s] = true
				out = append(out, s)
			}
		}
	}
	return out
}
