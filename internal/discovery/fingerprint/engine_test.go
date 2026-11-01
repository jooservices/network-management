package fingerprint

import "testing"

func TestConfidenceFormula(t *testing.T) {
	if got := combine([]int{50, 50}); got != 75 {
		t.Fatalf("50 and 50 -> 75, got %d", got)
	}
	if got := combine([]int{70, 75}); got != 92 {
		t.Fatalf("70 and 75 -> 92, got %d", got)
	}
	if got := combine([]int{100}); got != 100 {
		t.Fatalf("100 stays 100, got %d", got)
	}
	if got := combine(nil); got != 0 {
		t.Fatalf("no weights -> 0, got %d", got)
	}
	rules := []Rule{
		{ID: "a", Weight: 50, Match: Match{SysDescr: "alpha"}, Output: Output{Vendor: "v", Model: "m", VendorName: "V", ModelName: "M"}},
		{ID: "b", Weight: 50, Match: Match{HTTPTitle: "alpha"}, Output: Output{Vendor: "v", Model: "m", VendorName: "V", ModelName: "M"}},
	}
	res := Evaluate(Observation{SysDescr: "alpha", HTTPTitle: "alpha"}, rules, nil)
	if res.Best == nil || res.Best.Confidence != 75 || res.Conflict {
		t.Fatalf("combined identity: %+v", res.Best)
	}
}

func TestConflictAndTie(t *testing.T) {
	rules := []Rule{
		{ID: "a", Weight: 60, Match: Match{OpenPorts: []int{22}}, Output: Output{Vendor: "a", Model: "a/1", ModelName: "A"}},
		{ID: "b", Weight: 60, Match: Match{OpenPorts: []int{22}}, Output: Output{Vendor: "b", Model: "b/1", ModelName: "B"}},
	}
	res := Evaluate(Observation{OpenPorts: []int{22}}, rules, nil)
	if !res.Conflict || !res.Tie || res.Best == nil {
		t.Fatalf("equal models at 60 are a tie and a conflict: %+v", res)
	}
	low := Evaluate(Observation{OpenPorts: []int{22}}, []Rule{
		{ID: "a", Weight: 40, Match: Match{OpenPorts: []int{22}}, Output: Output{Model: "a/1", Vendor: "a"}},
		{ID: "b", Weight: 40, Match: Match{OpenPorts: []int{22}}, Output: Output{Model: "b/1", Vendor: "b"}},
	}, nil)
	if low.Conflict || !low.Tie {
		t.Fatalf("below 50 a tie is reported and is not a conflict: %+v conflict=%v", low.Best, low.Conflict)
	}
}

func TestEveryPackRuleMatchesItsSample(t *testing.T) {
	rules := Pack()
	if len(rules) < 30 {
		t.Fatalf("want about 30 rules, got %d", len(rules))
	}
	seen := map[string]bool{}
	for _, r := range rules {
		if seen[r.ID] {
			t.Fatalf("duplicate rule %s", r.ID)
		}
		seen[r.ID] = true
		if r.Weight < 1 || r.Weight > 100 || r.Output.Model == "" {
			t.Fatalf("rule %s is incomplete", r.ID)
		}
		sample, ok := samples[r.ID]
		if !ok {
			t.Fatalf("rule %s has no sample", r.ID)
		}
		res := Evaluate(sample, []Rule{r}, nil)
		if res.Best == nil || res.Best.Model != r.Output.Model || res.Best.Confidence != r.Weight {
			t.Fatalf("rule %s: got %+v", r.ID, res.Best)
		}
	}
}

func TestLabIdentities(t *testing.T) {
	rules := Pack()
	cases := []struct {
		name  string
		obs   Observation
		model string
		min   int
		max   int // 0 means no upper bound other than 100
	}{
		{"vigor", Observation{SysObjectID: "1.3.6.1.4.1.7367.3.1.1", SysDescr: "DrayTek Vigor3912S DrayOS 4.4.7"}, "draytek/vigor-3912s", 90, 0},
		{"cambium", Observation{SysObjectID: "1.3.6.1.4.1.17713.1", SysDescr: "Cambium cnMatrix EX2028-P"}, "cambium/cnmatrix-ex2028-p", 90, 0},
		{"synology", Observation{SysObjectID: "1.3.6.1.4.1.6574.1", SysDescr: "Synology DS925+", HTTPTitle: "DiskStation"}, "synology/ds925-plus", 90, 0},
		{"truenas", Observation{SysDescr: "TrueNAS SCALE 24.04 AOOSTAR WTR Pro"}, "aoostar/wtr-pro", 90, 0},
		{"esxi", Observation{SysObjectID: "1.3.6.1.4.1.6876.4.1", SysDescr: "VMware ESXi 8.0.2", MAC: "00:50:56:aa:bb:cc"}, "vmware/esxi", 90, 0},
		{"ubuntu", Observation{SysDescr: "Linux ubuntu 24.04 Net-SNMP"}, "generic/linux-server", 90, 0},
		{"apc", Observation{SysObjectID: "1.3.6.1.4.1.318.1.3", SysDescr: "APC Smart-UPS 1500"}, "apc/smart-ups", 90, 0},
		{"laserjet", Observation{SysObjectID: "1.3.6.1.4.1.11.2.3.9.1", SysDescr: "HP LaserJet M404"}, "hp/laserjet", 90, 0},
		{"raspberry-snmp", Observation{SysDescr: "Linux raspberrypi 6.1.0 Debian", MAC: "dc:a6:32:11:22:33"}, "raspberry-pi/pi-4b", 90, 0},
		{"raspberry-banner", Observation{MAC: "dc:a6:32:11:22:33", SSHBanner: "SSH-2.0-OpenSSH_9.2 Raspbian"}, "raspberry-pi/pi-4b", 50, 89},
		{"windows-ports", Observation{OpenPorts: []int{135, 445, 3389}}, "microsoft/windows-workstation", 50, 89},
		{"vmware-vm", Observation{MAC: "00:50:56:11:22:33", OpenPorts: []int{22, 443}}, "vmware/virtual-machine", 50, 89},
		{"unknown-switch", Observation{SysObjectID: "1.3.6.1.4.1.32473.1.24", SysDescr: "Generic switch"}, "", 0, 49},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res := Evaluate(tc.obs, rules, nil)
			if tc.model == "" {
				if res.Best != nil && res.Best.Model != "" && res.Best.Confidence >= 50 {
					t.Fatalf("expected no confident model, got %+v", res.Best)
				}
				return
			}
			if res.Conflict {
				t.Fatalf("conflict: %+v", res.All)
			}
			if res.Best == nil || res.Best.Model != tc.model {
				t.Fatalf("model: got %+v", res.Best)
			}
			if res.Best.Confidence < tc.min || (tc.max > 0 && res.Best.Confidence > tc.max) {
				t.Fatalf("confidence %d not in %d..%d", res.Best.Confidence, tc.min, tc.max)
			}
		})
	}
	vigor := Evaluate(Observation{SysObjectID: "1.3.6.1.4.1.7367.1", SysDescr: "DrayOS 4.4.7 Vigor3912S"}, rules, nil)
	if vigor.Best == nil || vigor.Best.Firmware != "4.4.7" {
		t.Fatalf("firmware group: %+v", vigor.Best)
	}
}

func TestCatalogHintBreaksSharedSysObjectID(t *testing.T) {
	hints := []Hint{
		{Model: "generic/linux-server", Vendor: "generic", VendorName: "Generic", ModelName: "Linux server", Category: "server", SysOIDs: []string{"1.3.6.1.4.1.8072.3.2.10"}},
		{Model: "raspberry-pi/pi-4b", Vendor: "raspberry-pi", VendorName: "Raspberry Pi", ModelName: "Raspberry Pi 4 Model B", Category: "mini-pc", SysOIDs: []string{"1.3.6.1.4.1.8072.3.2.10"}, OUIs: []string{"DC:A6:32"}},
		{Model: "draytek/vigor-3912s", Vendor: "draytek", VendorName: "DrayTek", ModelName: "Vigor 3912S", Category: "router", SysOIDs: []string{"1.3.6.1.4.1.7367"}, OUIs: []string{"00:1D:AA"}, LLDPs: []string{"DrayOS"}},
	}
	shared := Evaluate(Observation{SysObjectID: "1.3.6.1.4.1.8072.3.2.10"}, nil, hints)
	if shared.Best != nil && shared.Best.Confidence >= 50 {
		t.Fatalf("a shared sysObjectID is not a model: %+v", shared.Best)
	}
	unique := Evaluate(Observation{SysObjectID: "1.3.6.1.4.1.7367.1", SysDescr: "DrayOS"}, nil, hints)
	if unique.Best == nil || unique.Best.Model != "draytek/vigor-3912s" || unique.Best.Confidence < 85 {
		t.Fatalf("unique prefix plus lldp string: %+v", unique.Best)
	}
}

var samples = map[string]Observation{
	"draytek-sysobjectid":    {SysObjectID: "1.3.6.1.4.1.7367.1"},
	"draytek-sysdescr":       {SysDescr: "Vigor3912S"},
	"draytek-firmware":       {SysDescr: "DrayOS 4.4.7"},
	"cambium-sysobjectid":    {SysObjectID: "1.3.6.1.4.1.17713.5"},
	"cambium-sysdescr":       {SysDescr: "cnMatrix EX2028-P"},
	"synology-sysobjectid":   {SysObjectID: "1.3.6.1.4.1.6574.1"},
	"synology-model":         {SysDescr: "DS925+"},
	"synology-http":          {HTTPTitle: "Synology DiskStation"},
	"truenas-scale":          {SysDescr: "TrueNAS-SCALE-24.04"},
	"truenas-core":           {SysDescr: "TrueNAS-CORE-13.0"},
	"aoostar-sysdescr":       {SysDescr: "AOOSTAR WTR Pro"},
	"esxi-sysobjectid":       {SysObjectID: "1.3.6.1.4.1.6876.4"},
	"esxi-sysdescr":          {SysDescr: "VMware ESXi 8.0.2"},
	"proxmox-sysdescr":       {SysDescr: "Proxmox VE 8.2"},
	"unifi-sysdescr":         {SysDescr: "UniFi Dream Machine"},
	"edgerouter-sysdescr":    {SysDescr: "EdgeOS 2.0"},
	"mikrotik-sysdescr":      {SysDescr: "RouterOS 7.15"},
	"mikrotik-oui":           {MAC: "00:0c:42:11:22:33"},
	"omada-sysdescr":         {SysDescr: "Omada EAP"},
	"jetstream-sysdescr":     {SysDescr: "JetStream T1600G"},
	"cisco-iosxe":            {SysDescr: "Cisco IOS-XE 17.9"},
	"cisco-nxos":             {SysDescr: "Cisco NX-OS 10.2"},
	"cisco-ios":              {SysDescr: "Cisco IOS 15.2"},
	"aruba-sysdescr":         {SysDescr: "ArubaOS 8.10"},
	"netgear-sysdescr":       {SysDescr: "NETGEAR GS724"},
	"linux-ubuntu":           {SysDescr: "Ubuntu 24.04.1 LTS"},
	"linux-debian":           {SysDescr: "Debian GNU/Linux 12"},
	"windows-sysobjectid":    {SysObjectID: "1.3.6.1.4.1.311.1.1.3.1"},
	"windows-sysdescr":       {SysDescr: "Hardware: Windows Version 10"},
	"windows-ports":          {OpenPorts: []int{445, 3389}},
	"apc-sysobjectid":        {SysObjectID: "1.3.6.1.4.1.318.1"},
	"apc-sysdescr":           {SysDescr: "Smart-UPS 1500"},
	"hp-printer-sysobjectid": {SysObjectID: "1.3.6.1.4.1.11.2.3.9.1"},
	"hp-printer-sysdescr":    {SysDescr: "HP LaserJet M404"},
	"brother-sysdescr":       {SysDescr: "Brother HL-L2350DW"},
	"virtualbox-oui":         {MAC: "08:00:27:aa:bb:cc"},
	"raspberry-oui":          {MAC: "dc:a6:32:01:02:03"},
	"raspberry-sysdescr":     {SysDescr: "Linux raspberrypi 6.1.0"},
	"raspberry-ssh":          {SSHBanner: "SSH-2.0-OpenSSH_9.2 Raspbian"},
	"vmware-vm-oui":          {MAC: "00:50:56:01:02:03"},
	"linux-ssh":              {SSHBanner: "SSH-2.0-OpenSSH_9.6", MAC: "02:00:00:00:00:11"},
	"vcenter-http":           {HTTPTitle: "VMware vSphere Client"},
}
