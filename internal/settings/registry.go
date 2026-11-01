// Package settings is the typed store behind the Settings screen: every tunable value has a default, an allowed range and a
// description, is kept per organisation in PostgreSQL, and can be pinned by server configuration (then it is read-only in the UI).
package settings

import (
	"fmt"
	"time"
)

// Kind is the value type of a setting.
type Kind string

const (
	Int    Kind = "int"
	Bool   Kind = "bool"
	String Kind = "string"
	Enum   Kind = "enum"
)

// Def describes one setting.
type Def struct {
	Key         string   `json:"key"`
	Section     string   `json:"section"`
	Kind        Kind     `json:"type"`
	Default     any      `json:"default"`
	Min         *int     `json:"min,omitempty"`
	Max         *int     `json:"max,omitempty"`
	Options     []string `json:"options,omitempty"`
	Unit        string   `json:"unit,omitempty"`
	Description string   `json:"description"`
}

// Sections lists the screen sections in display order.
var Sections = []struct{ ID, Title string }{
	{"organisation", "Organisation"}, {"discovery", "Discovery"}, {"status", "Status"},
	{"vault", "Vault"}, {"security", "Security"}, {"retention", "Retention"},
}

func n(v int) *int { return &v }

func intDef(section, key string, def, min, max int, unit, desc string) Def {
	return Def{Key: key, Section: section, Kind: Int, Default: def, Min: n(min), Max: n(max), Unit: unit, Description: desc}
}

// Registry is the complete list of settings. Add a setting here and it appears in the API and the screen.
var Registry = []Def{
	{Key: "organisation.time_zone", Section: "organisation", Kind: String, Default: "UTC", Description: "Time zone used to show dates and to run daily schedules (an IANA name such as Asia/Ho_Chi_Minh)."},
	{Key: "organisation.date_format", Section: "organisation", Kind: Enum, Default: "iso", Options: []string{"iso", "dmy", "mdy"}, Description: "How dates are written: iso = 2026-11-01, dmy = 01/11/2026, mdy = 11/01/2026."},

	intDef("discovery", "discovery.auto_accept_confidence", 90, 50, 100, "%", "A discovered host at or above this match confidence is added to the inventory without review."),
	intDef("discovery", "discovery.review_confidence", 60, 10, 99, "%", "A discovered host at or above this confidence (and below auto-accept) waits in the review queue; lower ones are listed as unknown."),
	{Key: "discovery.default_schedule", Section: "discovery", Kind: Enum, Default: "off", Options: []string{"off", "daily", "weekly"}, Description: "How often the default scan runs on its own."},
	intDef("discovery", "discovery.rate_limit_per_second", 50, 1, 500, "probes/s", "The most probes a scan sends per second, so scans stay gentle on the network."),
	{Key: "discovery.auto_create_unknown", Section: "discovery", Kind: Bool, Default: false, Description: "Add hosts that cannot be recognised to the inventory as unnamed devices instead of waiting in the review queue."},
	intDef("discovery", "discovery.limits.global_concurrency", 256, 1, 256, "probes", "The most probes all scans together may have in flight."),
	intDef("discovery", "discovery.limits.global_pps", 1000, 1, 1000, "packets/s", "The most packets all scans together may send per second."),
	intDef("discovery", "discovery.stale_node_days", 30, 1, 365, "days", "A device not seen by any scan for this long is marked stale."),

	intDef("status", "status.interval_seconds", 30, 10, 600, "s", "How often each device is checked."),
	intDef("status", "status.fail_threshold", 3, 1, 10, "checks", "Consecutive failed results before a device is shown as offline."),
	intDef("status", "status.recover_threshold", 2, 1, 10, "checks", "Consecutive good results before a device leaves offline (or changes between online and degraded)."),
	intDef("status", "status.flap_changes", 5, 2, 20, "changes", "More confirmed status changes than this inside the flapping window mark a device as flapping."),
	intDef("status", "status.flap_window_minutes", 10, 1, 120, "min", "The window in which confirmed status changes are counted for the flapping rule."),
	intDef("status", "status.latency_threshold_ms", 200, 10, 5000, "ms", "A ping slower than this marks the device as degraded."),

	intDef("vault", "vault.reveal_hide_seconds", 15, 5, 120, "s", "A revealed secret hides itself after this long."),
	intDef("vault", "vault.stepup_minutes", 15, 1, 60, "min", "How long the vault stays open after an authenticator code."),

	intDef("security", "security.session_idle_minutes", 30, 5, 240, "min", "A signed-in person is signed out after this long without activity."),
	intDef("security", "security.session_absolute_hours", 12, 1, 72, "h", "A session ends after this long no matter what."),
	intDef("security", "security.min_password_length", 12, 8, 128, "chars", "The shortest password a person may choose."),

	intDef("retention", "retention.audit_days", 365, 30, 3650, "days", "Audit entries older than this are archived."),
	intDef("retention", "retention.check_results_days", 30, 1, 365, "days", "Raw check results older than this are removed."),
	intDef("retention", "retention.status_events_days", 365, 30, 3650, "days", "Status change events older than this are removed."),
	intDef("retention", "retention.metrics_days", 90, 7, 1095, "days", "Metric samples older than this are rolled up and removed."),
	intDef("retention", "retention.vm_purge_days", 30, 1, 365, "days", "A virtual machine that disappeared from its hypervisor is purged after this long."),
}

var byKey = func() map[string]Def {
	m := make(map[string]Def, len(Registry))
	for _, d := range Registry {
		m[d.Key] = d
	}
	return m
}()

// check returns the normalised value, or a human message saying what is wrong.
func (d Def) check(v any) (any, string) {
	switch d.Kind {
	case Int:
		if n, isInt := v.(int); isInt { // already normalised
			v = float64(n)
		}
		f, ok := v.(float64)
		if !ok || f != float64(int(f)) {
			return nil, "Enter a whole number."
		}
		i := int(f)
		if i < *d.Min || i > *d.Max {
			return nil, fmt.Sprintf("Enter a number from %d to %d.", *d.Min, *d.Max)
		}
		return i, ""
	case Bool:
		b, ok := v.(bool)
		if !ok {
			return nil, "Choose on or off."
		}
		return b, ""
	case Enum:
		s, _ := v.(string)
		for _, o := range d.Options {
			if o == s {
				return s, ""
			}
		}
		return nil, fmt.Sprintf("Choose one of: %v.", d.Options)
	default:
		s, ok := v.(string)
		if !ok || s == "" || len(s) > 100 {
			return nil, "Enter a value of up to 100 characters."
		}
		if d.Key == "organisation.time_zone" {
			if _, err := time.LoadLocation(s); err != nil {
				return nil, "Unknown time zone. Use a name such as Asia/Ho_Chi_Minh or UTC."
			}
		}
		return s, ""
	}
}
