package fingerprint

// Pack is the first fingerprint rule set. Rules are original to this project.
// Weights are 1..100. A single rule's confidence equals its weight; overlapping rules on the same model combine.
func Pack() []Rule {
	return []Rule{
		rule("draytek-sysobjectid", 70, Match{SysObjectIDPrefix: "1.3.6.1.4.1.7367"}, draytek),
		rule("draytek-sysdescr", 75, Match{SysDescr: `(?i)vigor\s*3912`}, draytek),
		rule("draytek-firmware", 40, Match{SysDescr: `(?i)drayos (?P<firmware>[0-9.]+)`}, draytekFirmware),
		rule("cambium-sysobjectid", 70, Match{SysObjectIDPrefix: "1.3.6.1.4.1.17713"}, cambium),
		rule("cambium-sysdescr", 75, Match{SysDescr: `(?i)cnmatrix|ex2028`}, cambium),
		rule("synology-sysobjectid", 70, Match{SysObjectIDPrefix: "1.3.6.1.4.1.6574"}, synology),
		rule("synology-model", 75, Match{SysDescr: `(?i)ds925`}, synology),
		rule("synology-http", 40, Match{HTTPTitle: `(?i)diskstation|synology`}, synology),
		rule("truenas-scale", 80, Match{SysDescr: `(?i)truenas[- ]scale`}, truenas),
		rule("truenas-core", 80, Match{SysDescr: `(?i)truenas[- ]core|freenas`}, truenasCore),
		rule("aoostar-sysdescr", 70, Match{SysDescr: `(?i)aoostar|wtr pro`}, truenas),
		rule("esxi-sysobjectid", 80, Match{SysObjectIDPrefix: "1.3.6.1.4.1.6876"}, esxi),
		rule("esxi-sysdescr", 70, Match{SysDescr: `(?i)vmware esxi`}, esxi),
		rule("proxmox-sysdescr", 90, Match{SysDescr: `(?i)proxmox`}, proxmox),
		rule("unifi-sysdescr", 85, Match{SysDescr: `(?i)unifi`}, unifi),
		rule("edgerouter-sysdescr", 85, Match{SysDescr: `(?i)edgerouter|edgeos`}, edgerouter),
		rule("mikrotik-sysdescr", 90, Match{SysDescr: `(?i)routeros|mikrotik`}, mikrotik),
		rule("mikrotik-oui", 40, Match{OUI: []string{"00:0C:42", "48:8F:5A", "E4:8D:8C"}}, mikrotik),
		rule("omada-sysdescr", 85, Match{SysDescr: `(?i)omada`}, omada),
		rule("jetstream-sysdescr", 80, Match{SysDescr: `(?i)jetstream`, NotSysDescr: `(?i)omada`}, jetstream),
		rule("cisco-iosxe", 90, Match{SysDescr: `(?i)ios[- ]xe`}, ciscoXE),
		rule("cisco-nxos", 90, Match{SysDescr: `(?i)nx-os`}, ciscoNX),
		rule("cisco-ios", 80, Match{SysDescr: `(?i)cisco ios`, NotSysDescr: `(?i)ios[- ]xe|nx-os`}, ciscoIOS),
		rule("aruba-sysdescr", 85, Match{SysDescr: `(?i)arubaos|aruba instant|procurve`}, aruba),
		rule("netgear-sysdescr", 80, Match{SysDescr: `(?i)netgear`}, netgear),
		rule("linux-ubuntu", 90, Match{SysDescr: `(?i)ubuntu`, NotSysDescr: `(?i)truenas|proxmox`}, ubuntu),
		rule("linux-debian", 85, Match{SysDescr: `(?i)debian`, NotSysDescr: `(?i)raspberry|ubuntu|truenas|proxmox`}, debian),
		rule("windows-sysobjectid", 85, Match{SysObjectIDPrefix: "1.3.6.1.4.1.311"}, windows),
		rule("windows-sysdescr", 50, Match{SysDescr: `(?i)windows`}, windows),
		rule("windows-ports", 75, Match{OpenPorts: []int{445, 3389}}, windows),
		rule("apc-sysobjectid", 85, Match{SysObjectIDPrefix: "1.3.6.1.4.1.318"}, apc),
		rule("apc-sysdescr", 50, Match{SysDescr: `(?i)smart-?ups`}, apc),
		rule("hp-printer-sysobjectid", 85, Match{SysObjectIDPrefix: "1.3.6.1.4.1.11.2.3.9.1"}, hpPrinter),
		rule("hp-printer-sysdescr", 60, Match{SysDescr: `(?i)laserjet`}, hpPrinter),
		rule("brother-sysdescr", 85, Match{SysDescr: `(?i)brother`}, brother),
		rule("virtualbox-oui", 85, Match{OUI: []string{"08:00:27"}}, vbox),
		rule("raspberry-oui", 70, Match{OUI: []string{"B8:27:EB", "DC:A6:32", "E4:5F:01", "D8:3A:DD"}}, raspberry),
		rule("raspberry-sysdescr", 80, Match{SysDescr: `(?i)raspberry ?pi`}, raspberry),
		rule("raspberry-ssh", 60, Match{SSHBanner: `(?i)raspbian|raspberry`}, raspberry),
		rule("vmware-vm-oui", 70, Match{OUI: []string{"00:50:56", "00:0C:29"}, NotSysObjectIDPrefix: "1.3.6.1.4.1.6876"}, vmwareVM),
		rule("linux-ssh", 70, Match{
			SSHBanner:   `(?i)openssh`,
			NotSysDescr: `(?i)raspberry|ubuntu|debian|truenas|proxmox|esxi`,
			NotOUI:      []string{"B8:27:EB", "DC:A6:32", "E4:5F:01", "D8:3A:DD", "08:00:27", "00:50:56", "00:0C:29"},
		}, linuxSSH),
		rule("vcenter-http", 80, Match{HTTPTitle: `(?i)vcenter|vsphere`, NotSysObjectIDPrefix: "1.3.6.1.4.1.6876"}, vcenter),
	}
}

func rule(id string, weight int, m Match, o Output) Rule {
	return Rule{ID: id, Source: "pack", Weight: weight, Match: m, Output: o}
}

var (
	draytek = Output{Vendor: "draytek", Series: "draytek/vigor-3900", Model: "draytek/vigor-3912s", Platform: "drayos",
		VendorName: "DrayTek", SeriesName: "Vigor 3900", ModelName: "Vigor 3912S", PlatformName: "DrayOS", Category: "router"}
	draytekFirmware = withGroup(draytek, "firmware")
	cambium         = Output{Vendor: "cambium", Series: "cambium/cnmatrix-ex2000", Model: "cambium/cnmatrix-ex2028-p", Platform: "cnmatrix-os",
		VendorName: "Cambium Networks", SeriesName: "cnMatrix EX2000", ModelName: "cnMatrix EX2028-P", PlatformName: "cnMatrix OS", Category: "switch"}
	synology = Output{Vendor: "synology", Series: "synology/plus-series", Model: "synology/ds925-plus", Platform: "synology-dsm",
		VendorName: "Synology", SeriesName: "Plus series", ModelName: "DS925+", PlatformName: "Synology DSM", Category: "nas"}
	truenas = Output{Vendor: "aoostar", Model: "aoostar/wtr-pro", Platform: "truenas-scale",
		VendorName: "AOOSTAR", ModelName: "WTR Pro", PlatformName: "TrueNAS SCALE", Category: "nas"}
	truenasCore = Output{Vendor: "ixsystems", Model: "ixsystems/truenas-core", Platform: "truenas-core",
		VendorName: "iXsystems", ModelName: "TrueNAS CORE", PlatformName: "TrueNAS CORE", Category: "nas"}
	esxi = Output{Vendor: "vmware", Series: "vmware/esxi-host", Model: "vmware/esxi", Platform: "vmware-esxi",
		VendorName: "VMware", SeriesName: "ESXi host", ModelName: "VMware ESXi host", PlatformName: "VMware ESXi", Category: "hypervisor"}
	proxmox = Output{Vendor: "proxmox", Model: "proxmox/ve", Platform: "proxmox-ve",
		VendorName: "Proxmox", ModelName: "Proxmox VE", PlatformName: "Proxmox VE", Category: "hypervisor"}
	unifi = Output{Vendor: "ubiquiti", Model: "ubiquiti/unifi", Platform: "unifi-os",
		VendorName: "Ubiquiti", ModelName: "UniFi", PlatformName: "UniFi OS", Category: "ap"}
	edgerouter = Output{Vendor: "ubiquiti", Model: "ubiquiti/edgerouter", Platform: "edgeos",
		VendorName: "Ubiquiti", ModelName: "EdgeRouter", PlatformName: "EdgeOS", Category: "router"}
	mikrotik = Output{Vendor: "mikrotik", Model: "mikrotik/routeros", Platform: "routeros",
		VendorName: "MikroTik", ModelName: "RouterOS", PlatformName: "RouterOS", Category: "router"}
	omada = Output{Vendor: "tp-link", Model: "tplink/omada", Platform: "omada",
		VendorName: "TP-Link", ModelName: "Omada", PlatformName: "Omada", Category: "ap"}
	jetstream = Output{Vendor: "tp-link", Model: "tplink/jetstream", Platform: "jetstream",
		VendorName: "TP-Link", ModelName: "JetStream", PlatformName: "JetStream", Category: "switch"}
	ciscoXE = Output{Vendor: "cisco", Model: "cisco/ios-xe", Platform: "ios-xe",
		VendorName: "Cisco", ModelName: "IOS XE", PlatformName: "IOS XE", Category: "switch"}
	ciscoNX = Output{Vendor: "cisco", Model: "cisco/nx-os", Platform: "nx-os",
		VendorName: "Cisco", ModelName: "NX-OS", PlatformName: "NX-OS", Category: "switch"}
	ciscoIOS = Output{Vendor: "cisco", Model: "cisco/ios", Platform: "ios",
		VendorName: "Cisco", ModelName: "IOS", PlatformName: "IOS", Category: "switch"}
	aruba = Output{Vendor: "hpe", Model: "hpe/aruba", Platform: "arubaos",
		VendorName: "HPE", ModelName: "Aruba", PlatformName: "ArubaOS", Category: "switch"}
	netgear = Output{Vendor: "netgear", Model: "netgear/switch", Platform: "netgear",
		VendorName: "Netgear", ModelName: "Netgear switch", PlatformName: "Netgear", Category: "switch"}
	ubuntu = Output{Vendor: "generic", Model: "generic/linux-server", Platform: "ubuntu",
		VendorName: "Generic", ModelName: "Linux server", PlatformName: "Ubuntu", Category: "server"}
	debian = Output{Vendor: "generic", Model: "generic/linux-server", Platform: "debian",
		VendorName: "Generic", ModelName: "Linux server", PlatformName: "Debian", Category: "server"}
	windows = Output{Vendor: "microsoft", Model: "microsoft/windows-workstation", Platform: "windows",
		VendorName: "Microsoft", ModelName: "Windows workstation", PlatformName: "Windows", Category: "workstation"}
	apc = Output{Vendor: "apc", Series: "apc/smart-ups", Model: "apc/smart-ups", Platform: "apc-firmware",
		VendorName: "APC", SeriesName: "Smart-UPS", ModelName: "Smart-UPS", PlatformName: "APC firmware", Category: "ups"}
	hpPrinter = Output{Vendor: "hp", Series: "hp/laserjet", Model: "hp/laserjet", Platform: "hp-printer-firmware",
		VendorName: "HP", SeriesName: "LaserJet", ModelName: "LaserJet", PlatformName: "HP printer firmware", Category: "printer"}
	brother = Output{Vendor: "brother", Model: "brother/printer", Platform: "brother",
		VendorName: "Brother", ModelName: "Brother printer", PlatformName: "Brother", Category: "printer"}
	vbox = Output{Vendor: "oracle", Model: "virtualbox/guest", Platform: "linux",
		VendorName: "Oracle", ModelName: "VirtualBox guest", PlatformName: "Linux", Category: "vm"}
	raspberry = Output{Vendor: "raspberry-pi", Series: "raspberry-pi/pi-4", Model: "raspberry-pi/pi-4b", Platform: "debian",
		VendorName: "Raspberry Pi", SeriesName: "Raspberry Pi 4", ModelName: "Raspberry Pi 4 Model B", PlatformName: "Debian", Category: "mini-pc"}
	vmwareVM = Output{Vendor: "vmware", Model: "vmware/virtual-machine", Platform: "ubuntu",
		VendorName: "VMware", ModelName: "VMware Virtual Platform", PlatformName: "Ubuntu", Category: "vm"}
	linuxSSH = Output{Vendor: "generic", Model: "generic/linux-server", Platform: "linux",
		VendorName: "Generic", ModelName: "Linux server", PlatformName: "Linux", Category: "server"}
	vcenter = Output{Vendor: "vmware", Model: "vmware/vcenter", Platform: "vmware-vcenter",
		VendorName: "VMware", ModelName: "vCenter", PlatformName: "VMware vCenter", Category: "server"}
)

func withGroup(o Output, firmware string) Output {
	o.FirmwareGroup = firmware
	return o
}
