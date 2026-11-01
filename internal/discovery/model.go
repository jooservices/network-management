// Package discovery scans networks, recognises hosts and merges them into the inventory.
package discovery

import (
	"context"
	"time"

	"github.com/jooservices/network-management/internal/discovery/fingerprint"
)

// DefaultPorts is the TCP list used when a target does not set its own (JOONETM-405 AC3).
var DefaultPorts = []int{22, 23, 53, 80, 443, 445, 3306, 5432, 8006, 8080, 8443, 902, 5000, 5001}

// Methods is which stages a target runs. SNMP and the identification probes can be turned off on their own.
type Methods struct {
	ICMP bool `json:"icmp"`
	ARP  bool `json:"arp"`
	TCP  bool `json:"tcp"`
	SNMP bool `json:"snmp"`
	HTTP bool `json:"http"`
	SSH  bool `json:"ssh"`
}

func defaultMethods() Methods {
	return Methods{ICMP: true, ARP: true, TCP: true, SNMP: true, HTTP: true, SSH: true}
}

// Target is a network the scanner watches.
type Target struct {
	ID                   string     `json:"id"`
	Name                 string     `json:"name"`
	Zone                 string     `json:"zone"`
	ZoneID               string     `json:"zone_id"`
	CIDRs                []string   `json:"cidrs"`
	Excludes             []string   `json:"excludes"`
	Methods              Methods    `json:"methods"`
	TCPPorts             []int      `json:"tcp_ports"`
	CredentialProfileIDs []string   `json:"credential_profile_ids"`
	ScheduleKind         string     `json:"schedule_kind"`
	EveryMinutes         int        `json:"every_minutes,omitempty"`
	Cron                 string     `json:"cron,omitempty"`
	Enabled              bool       `json:"enabled"`
	MaxConcurrent        int        `json:"max_concurrent"`
	PacketsPerSecond     int        `json:"packets_per_second"`
	TimeoutMS            int        `json:"timeout_ms"`
	ICMPRetries          int        `json:"icmp_retries"`
	NextRunAt            *time.Time `json:"next_run_at"`
	Version              int        `json:"version"`
}

// TargetInput is a create or patch body. Nil fields are left unchanged on patch.
type TargetInput struct {
	Name                 *string   `json:"name"`
	Zone                 *string   `json:"zone"`
	CIDRs                *[]string `json:"cidrs"`
	Excludes             *[]string `json:"excludes"`
	Methods              *Methods  `json:"methods"`
	TCPPorts             *[]int    `json:"tcp_ports"`
	CredentialProfileIDs *[]string `json:"credential_profile_ids"`
	ScheduleKind         *string   `json:"schedule_kind"`
	EveryMinutes         *int      `json:"every_minutes"`
	Cron                 *string   `json:"cron"`
	Enabled              *bool     `json:"enabled"`
	MaxConcurrent        *int      `json:"max_concurrent"`
	PacketsPerSecond     *int      `json:"packets_per_second"`
	TimeoutMS            *int      `json:"timeout_ms"`
	ICMPRetries          *int      `json:"icmp_retries"`
}

// Run is one execution of a target.
type Run struct {
	ID                string     `json:"id"`
	TargetID          string     `json:"target_id,omitempty"`
	State             string     `json:"state"`
	Trigger           string     `json:"trigger"`
	StartedAt         *time.Time `json:"started_at"`
	FinishedAt        *time.Time `json:"finished_at"`
	DurationSeconds   *int64     `json:"duration_seconds,omitempty"`
	HostsAlive        int        `json:"hosts_alive"`
	HostsNew          int        `json:"hosts_new"`
	HostsUpdated      int        `json:"hosts_updated"`
	HostsQueued       int        `json:"hosts_queued"`
	HostsUnrecognised int        `json:"hosts_unrecognised"`
	HostsIgnored      int        `json:"hosts_ignored"`
	HostsErrors       int        `json:"hosts_errors"`
	Warnings          []string   `json:"warnings"`
	Error             string     `json:"error,omitempty"`
	CreatedAt         time.Time  `json:"created_at"`
}

// HostOutcome is what the pipeline decided for one address.
type HostOutcome struct {
	IP        string         `json:"ip"`
	MAC       string         `json:"mac,omitempty"`
	Outcome   string         `json:"outcome"`
	ErrorCode string         `json:"error_code,omitempty"`
	NodeID    string         `json:"node_id,omitempty"`
	Detail    map[string]any `json:"detail"`
}

// Candidate is one row of the review queue.
type Candidate struct {
	ID             string                  `json:"id"`
	IP             string                  `json:"ip"`
	MAC            string                  `json:"mac,omitempty"`
	NameGuess      string                  `json:"name_guess"`
	Zone           string                  `json:"zone"`
	Tab            string                  `json:"tab"`
	Vendor         string                  `json:"vendor"`
	Series         string                  `json:"series"`
	Model          string                  `json:"model"`
	Platform       string                  `json:"platform"`
	VendorName     string                  `json:"vendor_name"`
	SeriesName     string                  `json:"series_name"`
	ModelName      string                  `json:"model_name"`
	PlatformName   string                  `json:"platform_name"`
	Category       string                  `json:"category"`
	Confidence     int                     `json:"confidence"`
	Firmware       string                  `json:"firmware,omitempty"`
	Serial         string                  `json:"serial,omitempty"`
	Evidence       []fingerprint.Evidence  `json:"evidence"`
	ConflictReason string                  `json:"conflict_reason,omitempty"`
	MatchNodeID    string                  `json:"match_node_id,omitempty"`
	FirstSeen      time.Time               `json:"first_seen_at"`
	LastSeen       time.Time               `json:"last_seen_at"`
	RunID          string                  `json:"run_id,omitempty"`
	Identity       *fingerprint.Identity   `json:"-"`
	Observation    fingerprint.Observation `json:"-"`
}

// Suggestion is a CIDR the target form can offer.
type Suggestion struct {
	CIDR   string `json:"cidr"`
	Source string `json:"source"` // interface or inventory
	Name   string `json:"name,omitempty"`
}

// Neighbour is one row of a neighbour (ARP) table.
type Neighbour struct {
	IP  string `json:"ip"`
	MAC string `json:"mac"`
}

// Neighbours reads a neighbour table. The lab implementation returns a fixed table; reading the OS table needs privileges.
type Neighbours interface {
	Table(ctx context.Context) ([]Neighbour, error)
}

// Observer supplies identification fields (SNMP, HTTP title, SSH banner) for one address.
// The lab implementation is keyed by IP so tests need no network.
type Observer interface {
	Observe(ctx context.Context, ip string) (fingerprint.Observation, error)
}
