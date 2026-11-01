// Package state is the status state machine: it turns the results of checks into one confirmed state per node, with flap
// protection. It has no database and no clock of its own, so every rule can be tested directly.
//
// Vocabulary (single source for the whole product): states online, degraded, offline, unknown, maintenance; flags flapping,
// unreachable; reasons are stable codes.
package state

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// States.
const (
	Online      = "online"
	Degraded    = "degraded"
	Offline     = "offline"
	Unknown     = "unknown"
	Maintenance = "maintenance"
)

// Flags.
const (
	Flapping    = "flapping"
	Unreachable = "unreachable"
)

// Reasons, stored as codes. ReasonText gives the sentence the UI shows.
const (
	ICMPTimeout     = "icmp_timeout"
	ICMPLatencyHigh = "icmp_latency_high"
	SNMPTimeout     = "snmp_timeout"
	TCPRefused      = "tcp_refused"
	TCPTimeout      = "tcp_timeout"
	HealthSignal    = "health_signal"
	PoweredOff      = "powered_off"
	ParentDown      = "parent_down"
	NotMonitored    = "not_monitored"
	NeverChecked    = "never_checked"
	CheckerDisabled = "checker_disabled"
)

var texts = map[string]string{
	ICMPTimeout: "No reply to ping", ICMPLatencyHigh: "Ping slower than threshold", SNMPTimeout: "No SNMP reply",
	TCPRefused: "Service port %s not answering", TCPTimeout: "Service port %s not answering", HealthSignal: "%s",
	PoweredOff: "Powered off", ParentDown: "Unreachable (parent down)", NotMonitored: "Not monitored",
	NeverChecked: "Not checked yet", CheckerDisabled: "Checks disabled",
}

// ReasonText is the human sentence for a reason code. detail fills the port or the connector text where the sentence has a blank.
func ReasonText(code, detail string) string {
	t, ok := texts[code]
	if !ok {
		return code
	}
	if strings.Contains(t, "%s") {
		return fmt.Sprintf(t, detail)
	}
	return t
}

// Config holds the tunable rules (settings status.*).
type Config struct {
	FailThreshold    int           // consecutive failed rounds before offline is confirmed
	RecoverThreshold int           // consecutive good rounds before a node leaves offline or changes between online and degraded
	FlapChanges      int           // more confirmed changes than this inside FlapWindow set the flapping flag
	FlapWindow       time.Duration // also the quiet time after which the flag clears
	LatencyMs        int           // ping slower than this is degraded
}

// Check is the outcome of one check in the latest round.
type Check struct {
	Kind     string // icmp, tcp, snmp
	Port     int
	OK       bool
	Critical bool
	Latency  time.Duration
	Reason   string // reason code when the check failed
}

// Observation is everything known about a node in one round.
type Observation struct {
	Monitored  bool
	PoweredOff bool
	Unhealthy  string // text from a connector health signal; empty = healthy
	Checks     []Check
}

// Memory is what the machine remembers about a node between rounds.
type Memory struct {
	Confirmed  string
	Reason     string
	Detail     string
	FailStreak int // consecutive rounds whose raw state was offline
	OkStreak   int // consecutive rounds whose raw state was not offline
	Pending    string
	PendingN   int
	Changes    []time.Time // confirmed state changes, newest last
	Flapping   bool
}

// Raw classifies one round without any history.
func Raw(o Observation, latencyMs int) (st, reason, detail string) {
	switch {
	case !o.Monitored:
		return Unknown, NotMonitored, ""
	case o.PoweredOff:
		return Offline, PoweredOff, ""
	case len(o.Checks) == 0 && o.Unhealthy == "":
		return Unknown, NeverChecked, ""
	}
	for _, c := range o.Checks {
		if c.Critical && !c.OK {
			return Offline, orDefault(c.Reason, ICMPTimeout), portDetail(c)
		}
	}
	for _, c := range o.Checks {
		if !c.Critical && !c.OK {
			return Degraded, orDefault(c.Reason, TCPTimeout), portDetail(c)
		}
	}
	if o.Unhealthy != "" {
		return Degraded, HealthSignal, o.Unhealthy
	}
	for _, c := range o.Checks {
		if c.Kind == "icmp" && c.OK && latencyMs > 0 && c.Latency > time.Duration(latencyMs)*time.Millisecond {
			return Degraded, ICMPLatencyHigh, ""
		}
	}
	return Online, "", ""
}

func orDefault(a, b string) string {
	if a == "" {
		return b
	}
	return a
}

func portDetail(c Check) string {
	if c.Port > 0 {
		return strconv.Itoa(c.Port)
	}
	return ""
}

// Change describes a confirmed change of state.
type Change struct {
	From, To string
	Reason   string
	Detail   string
}

// Step applies one round to the memory and says whether the confirmed state changed. The confirmation rule is the only one:
// offline needs FailThreshold rounds in a row, anything else needs RecoverThreshold. Facts that are not probes (powered off, not
// monitored) apply at once. The very first round of a node confirms online or degraded at once, because there is nothing to protect.
func Step(m Memory, o Observation, cfg Config, now time.Time) (Memory, *Change) {
	if m.Confirmed == "" {
		m.Confirmed, m.Reason = Unknown, NeverChecked
	}
	raw, reason, detail := Raw(o, cfg.LatencyMs)
	if raw == Offline {
		m.FailStreak++
		m.OkStreak = 0
	} else if raw != Unknown {
		m.OkStreak++
		m.FailStreak = 0
	}
	var change *Change
	apply := func(to string) {
		if to != m.Confirmed {
			change = &Change{From: m.Confirmed, To: to, Reason: reason, Detail: detail}
			m.Changes = append(m.Changes, now)
			m.Confirmed = to
			m.Pending, m.PendingN = "", 0
		}
		m.Reason, m.Detail = reason, detail
	}
	switch {
	case reason == PoweredOff || reason == NotMonitored:
		apply(raw)
	case raw == m.Confirmed:
		m.Reason, m.Detail = reason, detail
		m.Pending, m.PendingN = "", 0
	case raw == Unknown:
		// a round with nothing to say does not move a confirmed state
	default:
		if m.Pending == raw {
			m.PendingN++
		} else {
			m.Pending, m.PendingN = raw, 1
		}
		need := cfg.RecoverThreshold
		if raw == Offline {
			need = cfg.FailThreshold
		}
		if m.Confirmed == Unknown && raw != Offline {
			need = 1
		}
		if m.PendingN >= need {
			apply(raw)
		}
	}
	// flapping: more than FlapChanges confirmed changes inside the window; cleared after one quiet window
	keep := m.Changes[:0]
	for _, t := range m.Changes {
		if now.Sub(t) <= cfg.FlapWindow {
			keep = append(keep, t)
		}
	}
	m.Changes = keep
	if len(m.Changes) > cfg.FlapChanges {
		m.Flapping = true
	} else if len(m.Changes) == 0 {
		m.Flapping = false
	}
	return m, change
}

// View is what the product shows for a node.
type View struct {
	State  string   `json:"state"`
	Flags  []string `json:"flags"`
	Reason string   `json:"reason"`
	Text   string   `json:"reason_text"`
}

// Display turns the confirmed state into what is shown: maintenance hides outages, a parent that is down turns offline into
// "unreachable", and flapping is a flag next to the confirmed state.
func Display(m Memory, inMaintenance, parentDown bool) View {
	v := View{State: m.Confirmed, Reason: m.Reason, Flags: []string{}}
	if v.State == "" {
		v.State, v.Reason = Unknown, NeverChecked
	}
	if m.Flapping {
		v.Flags = append(v.Flags, Flapping)
	}
	if v.State == Offline && parentDown && v.Reason != PoweredOff {
		v.Flags = append(v.Flags, Unreachable)
		v.Reason = ParentDown
	}
	if inMaintenance {
		v.State = Maintenance
	}
	v.Text = ReasonText(v.Reason, m.Detail)
	return v
}
