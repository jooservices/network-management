// Package seed loads the fictional sample lab (the same 23 devices as the design prototype, all in 10.99.x.x and 10.98.x.x)
// so a fresh install can be explored and tested without touching a real network.
package seed

import (
	"context"
	"fmt"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/inventory"
)

type dev struct {
	name, typ, vendor, series, model, platform string
	ips                                        []string
	zone, site, room, rack                     string
	tags                                       []string
	serial, notes                              string
	host                                       int // 1-based index of the hosting node, 0 = none
	vm                                         string
}

var devices = []dev{
	{name: "sim-vigor3912s", typ: "router", vendor: "DrayTek", series: "Vigor", model: "3912S", platform: "DrayOS 4.4.7", ips: []string{"10.99.1.1", "10.99.10.1"}, rack: "Rack A", tags: []string{"core", "edge"}, serial: "DT3912-0001"},
	{name: "sim-cnmatrix-ex2028p", typ: "switch", vendor: "Cambium", series: "cnMatrix", model: "EX2028-P", platform: "cnMatrix OS", ips: []string{"10.99.1.2"}, rack: "Rack A", tags: []string{"core", "poe"}, serial: "CB2028-4412"},
	{name: "sim-switch-generic", typ: "switch", ips: []string{"10.99.1.3"}, rack: "Rack A", tags: []string{"unrecognised"}, notes: "Generic switch. LLDP, FDB and ARP only; not identified."},
	{name: "sim-ds925", typ: "nas", vendor: "Synology", series: "DiskStation", model: "DS925+", platform: "DSM 7.2", ips: []string{"10.99.1.4"}, rack: "Rack A", tags: []string{"storage", "backup"}, serial: "SY925-7781"},
	{name: "sim-truenas", typ: "nas", vendor: "AOOSTAR", series: "WTR", model: "WTR Pro", platform: "TrueNAS SCALE", ips: []string{"10.99.1.7"}, rack: "Rack A", tags: []string{"storage"}},
	{name: "sim-ups", typ: "ups", vendor: "APC", series: "Smart-UPS", model: "SMT1500", platform: "APC firmware", ips: []string{"10.99.1.20"}, rack: "Rack A", tags: []string{"power"}},
	{name: "sim-win-ws-01", typ: "workstation", platform: "Windows 11", ips: []string{"10.99.2.10"}, zone: "Workstations", room: "Office", tags: []string{"staff"}},
	{name: "sim-printer", typ: "printer", vendor: "HP", series: "LaserJet", model: "M404dn", platform: "HP firmware", ips: []string{"10.99.2.30"}, zone: "Workstations", room: "Office", tags: []string{"office"}, notes: "Toner low reported over SNMP."},
	{name: "sim-plain-01", typ: "other", ips: []string{"10.99.2.50"}, zone: "Workstations", room: "Office", tags: []string{"unidentified"}, notes: "Responds to ping only. No identity."},
	{name: "sim-esxi-01", typ: "hypervisor", vendor: "VMware", series: "ESXi", model: "8.0", platform: "ESXi 8.0", ips: []string{"10.99.10.2"}, zone: "Servers", rack: "Rack B", tags: []string{"hypervisor"}},
	{name: "sim-esxi-02", typ: "hypervisor", vendor: "VMware", series: "ESXi", model: "8.0", platform: "ESXi 8.0", zone: "Servers", rack: "Rack B", tags: []string{"hypervisor", "migration-target"}, notes: "Migration target, not yet cabled."},
	{name: "sim-vcsim", typ: "server", vendor: "VMware", platform: "vCenter API endpoint", ips: []string{"10.99.10.3"}, zone: "Servers", tags: []string{"api"}},
	{name: "sim-linux-01", typ: "server", platform: "Ubuntu 24.04", ips: []string{"10.99.10.10"}, zone: "Servers", rack: "Rack B", tags: []string{"monitoring"}},
	{name: "sim-vm-db-01", typ: "vm", platform: "Ubuntu 24.04", ips: []string{"10.99.10.21"}, zone: "Servers", host: 10, tags: []string{"mariadb"}, vm: "running"},
	{name: "sim-vm-db-02", typ: "vm", platform: "Ubuntu 24.04", ips: []string{"10.99.10.22"}, zone: "Servers", host: 10, tags: []string{"postgres"}, vm: "running"},
	{name: "sim-vm-monitor-01", typ: "vm", platform: "Ubuntu 24.04", ips: []string{"10.99.10.23"}, zone: "Servers", host: 10, tags: []string{"monitoring"}, vm: "running"},
	{name: "sim-vm-web-01", typ: "vm", platform: "Ubuntu 24.04", ips: []string{"10.99.10.24"}, zone: "Servers", host: 10, tags: []string{"web"}, vm: "running"},
	{name: "sim-vm-app-01", typ: "vm", platform: "Ubuntu 24.04", ips: []string{"10.99.10.25"}, zone: "Servers", host: 10, tags: []string{"redis", "rabbitmq"}, vm: "running"},
	{name: "sim-vm-old-01", typ: "vm", platform: "Ubuntu 22.04", ips: []string{"10.99.10.26"}, zone: "Servers", host: 10, tags: []string{"legacy"}, vm: "powered-off"},
	{name: "sim-vbox-01", typ: "server", platform: "Linux + VirtualBox", ips: []string{"10.99.10.30"}, zone: "Servers", tags: []string{"virtualbox"}, notes: "Hosts 3 guests, synced read-only over SSH."},
	{name: "sim-snmpd-v3matrix", typ: "server", platform: "net-snmp (SNMPv3 test agent)", ips: []string{"10.99.10.50"}, zone: "Servers", tags: []string{"test"}},
	{name: "sim-rpi-jump-01", typ: "server", vendor: "Raspberry Pi", series: "4", model: "Model B", platform: "Debian 12", ips: []string{"10.98.1.10"}, zone: "Remote", site: "Remote site", room: "Closet", tags: []string{"jump-host"}},
	{name: "sim-rpi-jump-02", typ: "server", vendor: "Raspberry Pi", series: "4", model: "Model B", platform: "Debian 12", ips: []string{"10.98.1.11"}, zone: "Remote", site: "Remote site", room: "Closet", tags: []string{"jump-host"}},
}

type lk struct {
	a, b         int
	aPort, bPort string
	speed        string
}

var links = []lk{
	{1, 2, "lan1", "port1", "10G"}, {2, 3, "port2", "ge1", "1G"}, {2, 4, "port3", "eth0", "1G"}, {2, 5, "port4", "eno1", "2.5G"}, {2, 6, "port5", "nic", "100M"},
	{2, 10, "port9", "vmnic0", "10G"}, {2, 11, "port10", "vmnic0", "10G"}, {2, 13, "port11", "ens1", "1G"}, {2, 20, "port12", "eth0", "1G"}, {2, 21, "port13", "eth0", "1G"},
	{3, 7, "ge3", "Ethernet", "1G"}, {3, 8, "ge4", "eth0", "100M"}, {3, 9, "ge5", "eth0", "100M"}, {10, 12, "vnet0", "eth0", "virtual"},
	{1, 22, "wan2", "eth0", "VPN"}, {1, 23, "wan3", "eth0", "VPN"},
	{10, 14, "vSwitch0", "vnic0", "virtual"}, {10, 15, "vSwitch0", "vnic0", "virtual"}, {10, 16, "vSwitch0", "vnic0", "virtual"},
	{10, 17, "vSwitch0", "vnic0", "virtual"}, {10, 18, "vSwitch0", "vnic0", "virtual"}, {10, 19, "vSwitch0", "vnic0", "virtual"},
}

var subnets = []struct {
	cidr string
	vlan int
	name string
}{{"10.99.1.0/24", 10, "Infrastructure"}, {"10.99.2.0/24", 20, "Workstations"}, {"10.99.3.0/24", 30, "IoT"}, {"10.99.10.0/24", 100, "Servers"}, {"10.98.1.0/24", 200, "Remote"}}

var zones = []string{"Lab LAN", "Workstations", "Servers", "Remote"}

// services are the open ports given to each type so the checker has something to check.
func services(typ string) []inventory.OpenPort {
	tcp := func(p int, n string) inventory.OpenPort {
		return inventory.OpenPort{Port: p, Proto: "tcp", Name: n, State: "open"}
	}
	switch typ {
	case "router", "switch":
		return []inventory.OpenPort{tcp(22, "ssh"), tcp(443, "https")}
	case "nas":
		return []inventory.OpenPort{tcp(443, "https"), tcp(445, "smb")}
	case "hypervisor":
		return []inventory.OpenPort{tcp(443, "https"), tcp(22, "ssh")}
	case "server", "vm":
		return []inventory.OpenPort{tcp(22, "ssh")}
	case "printer":
		return []inventory.OpenPort{tcp(9100, "jetdirect")}
	}
	return nil
}

// Principal is the identity the seed acts as: it may write everywhere and is recorded as "Sample lab seed" in the audit log.
func Principal() *identity.Principal {
	perms := map[string]bool{"node.read": true, "node.write": true, "link.write": true}
	return &identity.Principal{UserID: "00000000-0000-0000-0000-000000000000", Name: "Sample lab seed", Grants: []identity.Grant{{Role: "Owner", ScopeType: "all", Permissions: perms}}}
}

func mac(i int) string {
	a := []string{"a1", "b2", "c3", "d4", "e5", "f6"}
	return fmt.Sprintf("02:99:%s:%02x:%02x:%02x", a[i%6], 10+i, 40+i*3, 90-i)
}

// Result says what a run did.
type Result struct{ Zones, Locations, Subnets, Nodes, Links, Skipped int }

// SampleLab loads the sample lab. It can be run again: anything that already exists is left alone.
func SampleLab(ctx context.Context, inv *inventory.Service) (*Result, error) {
	p := Principal()
	res := &Result{}
	existingZones := map[string]bool{}
	zs, err := inv.Zones(ctx)
	if err != nil {
		return nil, err
	}
	for _, z := range zs {
		existingZones[z.Name] = true
	}
	for _, z := range zones {
		if existingZones[z] {
			continue
		}
		if _, err := inv.CreateZone(ctx, p, z, "", "Sample lab"); err != nil {
			return nil, fmt.Errorf("zone %s: %w", z, err)
		}
		res.Zones++
	}
	for _, s := range subnets {
		vlan := s.vlan
		if _, err := inv.CreateSubnet(ctx, p, inventory.SubnetInput{CIDR: s.cidr, VLANID: &vlan, VLANName: s.name}); err == nil {
			res.Subnets++
		}
	}
	// locations: site > room > rack
	locs := map[string]string{} // "site/room/rack" -> id
	ensure := func(kind, name string, parent *string, key string) (string, error) {
		if id, ok := locs[key]; ok {
			return id, nil
		}
		ll, err := inv.Locations(ctx)
		if err != nil {
			return "", err
		}
		for _, l := range ll {
			if l.Kind == kind && l.Name == name && ((parent == nil && l.ParentID == nil) || (parent != nil && l.ParentID != nil && *l.ParentID == *parent)) {
				locs[key] = l.ID
				return l.ID, nil
			}
		}
		l, err := inv.CreateLocation(ctx, p, kind, name, parent)
		if err != nil {
			return "", err
		}
		res.Locations++
		locs[key] = l.ID
		return l.ID, nil
	}
	ids := make([]string, len(devices))
	for i, d := range devices {
		existing, _, err := inv.List(ctx, p, inventory.Query{Q: d.name, Limit: 50})
		if err != nil {
			return nil, err
		}
		for _, n := range existing {
			if n.Name == d.name {
				ids[i] = n.ID
			}
		}
		if ids[i] != "" {
			res.Skipped++
			continue
		}
		site := d.site
		if site == "" {
			site = "Home lab"
		}
		room := d.room
		if room == "" {
			room = "Server room"
		}
		siteID, err := ensure("site", site, nil, site)
		if err != nil {
			return nil, err
		}
		locID, err := ensure("room", room, &siteID, site+"/"+room)
		if err != nil {
			return nil, err
		}
		if d.rack != "" {
			if locID, err = ensure("rack", d.rack, &locID, site+"/"+room+"/"+d.rack); err != nil {
				return nil, err
			}
		}
		zone := d.zone
		if zone == "" {
			zone = "Lab LAN"
		}
		in := inventory.NodeInput{Name: &d.name, Type: &d.typ, Zone: &zone, LocationID: &locID, Vendor: &d.vendor, Series: &d.series, Model: &d.model, Platform: &d.platform,
			Serial: &d.serial, Notes: &d.notes, Tags: &d.tags, IPs: &d.ips}
		if len(d.ips) > 0 {
			ifs := []inventory.InterfaceIn{{Name: "eth0", MAC: mac(i), Up: true}}
			in.Interfaces = &ifs
		}
		if sv := services(d.typ); sv != nil && len(d.ips) > 0 {
			in.Services = &sv
		}
		if d.host > 0 && ids[d.host-1] != "" {
			in.HostID = &ids[d.host-1]
		}
		if d.vm != "" {
			in.VMState = &d.vm
		}
		n, err := inv.Create(ctx, p, in, inventory.SourceImport)
		if err != nil {
			return nil, fmt.Errorf("node %s: %w", d.name, err)
		}
		ids[i] = n.ID
		res.Nodes++
	}
	for _, l := range links {
		if ids[l.a-1] == "" || ids[l.b-1] == "" {
			continue
		}
		if _, err := inv.CreateLink(ctx, p, ids[l.a-1], ids[l.b-1], l.aPort, l.bPort, l.speed); err == nil {
			res.Links++
		}
	}
	return res, nil
}
