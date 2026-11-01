// Package inventory is the list of everything on the network: nodes (devices and VMs), their interfaces, addresses and services,
// the links between them, and the zones, locations and subnets that organise them.
package inventory

import "time"

// Node is a device or a virtual machine.
type Node struct {
	ID         string         `json:"id"`
	Name       string         `json:"name"`
	Type       string         `json:"type"`
	Zone       string         `json:"zone"`
	ZoneID     string         `json:"zone_id"`
	LocationID *string        `json:"location_id"`
	Vendor     string         `json:"vendor"`
	Series     string         `json:"series"`
	Model      string         `json:"model"`
	Platform   string         `json:"platform"`
	Serial     string         `json:"serial"`
	Firmware   string         `json:"firmware"`
	AssetTag   string         `json:"asset_tag"`
	Notes      string         `json:"notes"`
	Tags       []string       `json:"tags"`
	Status     string         `json:"status"`
	Flags      []string       `json:"flags"`
	Origin     string         `json:"origin"`
	Locked     bool           `json:"identity_locked"`
	Provenance map[string]any `json:"provenance"`
	Custom     map[string]any `json:"custom"`
	HostID     *string        `json:"host_id"`
	VMState    string         `json:"vm_state"`
	Pos        *Position      `json:"position"`
	Version    int            `json:"version"`
	Archived   bool           `json:"archived"`
	ArchivedAt *time.Time     `json:"archived_at"`
	ArchivedBy string         `json:"archived_by"`
	FirstSeen  time.Time      `json:"first_seen_at"`
	LastSeen   *time.Time     `json:"last_seen_at"`
	IPs        []IP           `json:"ips"`
	Interfaces []Interface    `json:"interfaces"`
	Services   []OpenPort     `json:"services"`
}

// Position is where the node sits on the map.
type Position struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// IP is an address of a node.
type IP struct {
	IP      string `json:"ip"`
	Primary bool   `json:"primary"`
}

// Interface is a network port of a node.
type Interface struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	MAC   string `json:"mac"`
	Speed string `json:"speed"`
	Up    bool   `json:"up"`
}

// OpenPort is an open port (service) on a node.
type OpenPort struct {
	Port  int    `json:"port"`
	Proto string `json:"proto"`
	Name  string `json:"name"`
	State string `json:"state"`
}

// Link joins two nodes.
type Link struct {
	ID         string  `json:"id"`
	A          string  `json:"a"`
	B          string  `json:"b"`
	APort      string  `json:"a_port"`
	BPort      string  `json:"b_port"`
	Speed      string  `json:"speed"`
	Kind       string  `json:"kind"`
	Confidence float32 `json:"confidence"`
	Confirmed  bool    `json:"confirmed"`
	Locked     bool    `json:"locked"`
	Hidden     bool    `json:"hidden"`
	Down       bool    `json:"down"`
}

// Zone groups nodes.
type Zone struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Color       string `json:"color"`
	Description string `json:"description"`
	Nodes       int    `json:"node_count"`
}

// Location is a site, room or rack.
type Location struct {
	ID       string  `json:"id"`
	ParentID *string `json:"parent_id"`
	Kind     string  `json:"kind"`
	Name     string  `json:"name"`
	Nodes    int     `json:"node_count"`
}

// Subnet is an address range with its VLAN.
type Subnet struct {
	ID       string  `json:"id"`
	CIDR     string  `json:"cidr"`
	VLANID   *int    `json:"vlan_id"`
	VLANName string  `json:"vlan_name"`
	Gateway  *string `json:"gateway"`
	Nodes    int     `json:"node_count"`
}

// NodeType describes a kind of node and the extra fields it carries.
type NodeType struct {
	ID      string      `json:"id"`
	Label   string      `json:"label"`
	Icon    string      `json:"icon"`
	Fields  []TypeField `json:"fields"`
	Builtin bool        `json:"builtin"`
	Nodes   int         `json:"node_count"`
}

// TypeField is one extra field of a node type.
type TypeField struct {
	Key      string   `json:"key"`
	Label    string   `json:"label"`
	Type     string   `json:"type"` // text, number, bool, select
	Required bool     `json:"required"`
	Options  []string `json:"options,omitempty"`
}

// SavedView is a named set of list filters that belongs to one person.
type SavedView struct {
	ID      string         `json:"id"`
	Name    string         `json:"name"`
	Filters map[string]any `json:"filters"`
	// IsDefault marks the view that opens first; it is kept inside the stored filters under defaultKey.
	IsDefault bool `json:"is_default"`
}

// Query filters the node list.
type Query struct {
	Q        string
	Zone     string
	Type     string
	Status   string
	Tag      string
	Archived bool
	Sort     string // name, type, zone, status, ip, seen
	Desc     bool
	Offset   int
	Limit    int
	Zones    []string // when non-nil, only these zones are visible (zone-scoped role)
}

// Summary counts nodes by status.
type Summary struct {
	Total       int            `json:"total"`
	ByStatus    map[string]int `json:"by_status"`
	ByZone      map[string]int `json:"by_zone"`
	Links       int            `json:"links"`
	Maintenance int            `json:"maintenance"`
}
