package state_test

import (
	"testing"
	"time"

	"github.com/jooservices/network-management/internal/status/state"
)

var cfg = state.Config{FailThreshold: 3, RecoverThreshold: 2, FlapChanges: 5, FlapWindow: 10 * time.Minute, LatencyMs: 200}

func icmp(ok bool, ms int) state.Check {
	return state.Check{Kind: "icmp", OK: ok, Critical: true, Latency: time.Duration(ms) * time.Millisecond, Reason: state.ICMPTimeout}
}
func tcp(ok bool) state.Check {
	return state.Check{Kind: "tcp", Port: 443, OK: ok, Reason: state.TCPTimeout}
}
func obs(c ...state.Check) state.Observation { return state.Observation{Monitored: true, Checks: c} }

func TestRawClassification(t *testing.T) {
	for name, tc := range map[string]struct {
		o      state.Observation
		state  string
		reason string
	}{
		"all pass":                 {obs(icmp(true, 5), tcp(true)), state.Online, ""},
		"critical fails":           {obs(icmp(false, 0), tcp(true)), state.Offline, state.ICMPTimeout},
		"non-critical fails":       {obs(icmp(true, 5), tcp(false)), state.Degraded, state.TCPTimeout},
		"slow ping":                {obs(icmp(true, 450)), state.Degraded, state.ICMPLatencyHigh},
		"unhealthy connector":      {state.Observation{Monitored: true, Checks: []state.Check{icmp(true, 5)}, Unhealthy: "Pool tank degraded"}, state.Degraded, state.HealthSignal},
		"powered off":              {state.Observation{Monitored: true, PoweredOff: true}, state.Offline, state.PoweredOff},
		"not monitored":            {state.Observation{}, state.Unknown, state.NotMonitored},
		"monitored, no result yet": {state.Observation{Monitored: true}, state.Unknown, state.NeverChecked},
	} {
		st, reason, _ := state.Raw(tc.o, cfg.LatencyMs)
		if st != tc.state || reason != tc.reason {
			t.Errorf("%s: got %s/%s want %s/%s", name, st, reason, tc.state, tc.reason)
		}
	}
}

func TestOfflineNeedsFailThresholdRoundsAndRecoveryNeedsRecoverThreshold(t *testing.T) {
	now := time.Now()
	m, ch := state.Step(state.Memory{}, obs(icmp(true, 5)), cfg, now)
	if m.Confirmed != state.Online || ch == nil || ch.From != state.Unknown {
		t.Fatalf("first good round confirms online at once: %+v %v", m, ch)
	}
	for i := 1; i <= 2; i++ {
		m, ch = state.Step(m, obs(icmp(false, 0)), cfg, now.Add(time.Duration(i)*time.Minute))
		if m.Confirmed != state.Online || ch != nil {
			t.Fatalf("round %d of failure must not flip yet: %+v", i, m)
		}
	}
	m, ch = state.Step(m, obs(icmp(false, 0)), cfg, now.Add(3*time.Minute))
	if m.Confirmed != state.Offline || ch == nil || ch.Reason != state.ICMPTimeout {
		t.Fatalf("third failure confirms offline: %+v %v", m, ch)
	}
	m, ch = state.Step(m, obs(icmp(true, 5)), cfg, now.Add(4*time.Minute))
	if m.Confirmed != state.Offline || ch != nil {
		t.Fatal("one good round is not enough to recover")
	}
	m, ch = state.Step(m, obs(icmp(true, 5)), cfg, now.Add(5*time.Minute))
	if m.Confirmed != state.Online || ch == nil || ch.From != state.Offline {
		t.Fatalf("two good rounds recover: %+v", m)
	}
}

func TestASingleBlipNeverChangesTheConfirmedState(t *testing.T) {
	now := time.Now()
	m, _ := state.Step(state.Memory{}, obs(icmp(true, 5)), cfg, now)
	for i := 1; i < 20; i++ {
		ok := i%2 == 0 // fail, ok, fail, ok ...
		m, _ = state.Step(m, obs(icmp(ok, 5)), cfg, now.Add(time.Duration(i)*30*time.Second))
		if m.Confirmed != state.Online {
			t.Fatalf("alternating results flipped the state at round %d", i)
		}
	}
}

func TestPoweredOffAndNotMonitoredApplyImmediately(t *testing.T) {
	now := time.Now()
	m, _ := state.Step(state.Memory{}, obs(icmp(true, 5)), cfg, now)
	m, ch := state.Step(m, state.Observation{Monitored: true, PoweredOff: true}, cfg, now.Add(time.Second))
	if m.Confirmed != state.Offline || m.Reason != state.PoweredOff || ch == nil {
		t.Fatalf("a hypervisor fact is not a probe: %+v", m)
	}
	m, _ = state.Step(m, state.Observation{}, cfg, now.Add(2*time.Second))
	if m.Confirmed != state.Unknown || m.Reason != state.NotMonitored {
		t.Fatalf("not monitored: %+v", m)
	}
}

func TestFlappingIsAFlagThatKeepsTheConfirmedState(t *testing.T) {
	now := time.Now()
	c := cfg
	c.FailThreshold, c.RecoverThreshold = 1, 1
	m, _ := state.Step(state.Memory{}, obs(icmp(true, 5)), c, now)
	for i := 1; i <= 6; i++ {
		m, _ = state.Step(m, obs(icmp(i%2 == 0, 5)), c, now.Add(time.Duration(i)*20*time.Second))
	}
	if !m.Flapping {
		t.Fatalf("more than 5 changes in 10 minutes must flag flapping: %d changes", len(m.Changes))
	}
	v := state.Display(m, false, false)
	if v.State != m.Confirmed || len(v.Flags) != 1 || v.Flags[0] != state.Flapping {
		t.Fatalf("flag next to the confirmed state: %+v", v)
	}
	// stay quiet for a full window: the flag clears
	last := now.Add(7 * 20 * time.Second)
	m, _ = state.Step(m, obs(icmp(m.Confirmed == state.Online, 5)), c, last.Add(11*time.Minute))
	if m.Flapping {
		t.Fatal("one quiet window clears the flag")
	}
}

func TestDisplayMaintenanceAndUnreachable(t *testing.T) {
	m := state.Memory{Confirmed: state.Offline, Reason: state.ICMPTimeout}
	if v := state.Display(m, true, false); v.State != state.Maintenance {
		t.Fatalf("maintenance hides the outage: %+v", v)
	}
	v := state.Display(m, false, true)
	if v.State != state.Offline || v.Reason != state.ParentDown || v.Text != "Unreachable (parent down)" || v.Flags[0] != state.Unreachable {
		t.Fatalf("child of a down parent: %+v", v)
	}
	if v := state.Display(state.Memory{Confirmed: state.Offline, Reason: state.PoweredOff}, false, true); v.Reason != state.PoweredOff || len(v.Flags) != 0 {
		t.Fatalf("a powered-off VM is not 'unreachable': %+v", v)
	}
	if v := state.Display(state.Memory{}, false, false); v.State != state.Unknown || v.Text != "Not checked yet" {
		t.Fatalf("never checked: %+v", v)
	}
}

func TestReasonText(t *testing.T) {
	for code, want := range map[string]string{
		state.ICMPTimeout: "No reply to ping", state.PoweredOff: "Powered off", state.NotMonitored: "Not monitored",
	} {
		if got := state.ReasonText(code, ""); got != want {
			t.Errorf("%s: %q", code, got)
		}
	}
	if got := state.ReasonText(state.TCPTimeout, "443"); got != "Service port 443 not answering" {
		t.Errorf("tcp: %q", got)
	}
	if got := state.ReasonText(state.HealthSignal, "Pool tank degraded"); got != "Pool tank degraded" {
		t.Errorf("health: %q", got)
	}
}
