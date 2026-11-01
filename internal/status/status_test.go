package status_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apptest"
	"github.com/jooservices/network-management/internal/platform/db/dbtest"
	"github.com/jooservices/network-management/internal/platform/events"
	"github.com/jooservices/network-management/internal/settings"
	"github.com/jooservices/network-management/internal/status"
)

type m = map[string]any

type rig struct {
	app *apptest.App
	lab *status.LabProber
	eng *status.Engine
	sub *events.Subscription
	ctx context.Context
}

func newRig(t *testing.T) *rig {
	t.Helper()
	app := apptest.New(t, func(api chi.Router, a *apptest.App) {
		inventory.New(a.Pool, nil).Routes(api)
		status.NewAPI(a.Pool, a.Clock).Routes(api)
		settings.New(a.Pool).Routes(api)
	})
	bus := events.New()
	lab := status.NewLab()
	r := &rig{app: app, lab: lab, ctx: context.Background(), sub: bus.Subscribe(64, status.EventStatusChanged)}
	r.eng = status.NewEngine(app.Pool, lab, bus, settings.New(app.Pool), nil, app.Clock)
	return r
}

// keepAlive stops the signed-in sessions from timing out when a test moves the clock a long way.
func (r *rig) keepAlive(t *testing.T) {
	t.Helper()
	if _, err := r.app.Pool.Exec(r.ctx, `UPDATE sessions SET last_seen_at = $1::timestamptz, expires_at = $1::timestamptz + interval '12 hours'`, r.app.Now); err != nil {
		t.Fatal(err)
	}
}

// round moves the clock past one check interval and runs the checker once.
func (r *rig) round(t *testing.T) {
	t.Helper()
	r.app.Now = r.app.Now.Add(31 * time.Second)
	if _, err := r.eng.Round(r.ctx); err != nil {
		t.Fatal(err)
	}
}

func (r *rig) rounds(t *testing.T, n int) {
	for i := 0; i < n; i++ {
		r.round(t)
	}
}

func (r *rig) node(t *testing.T, name, ip string, extra m) string {
	t.Helper()
	body := m{"name": name, "type": "server", "ips": []string{ip}, "services": []m{{"port": 443, "proto": "tcp", "name": "https", "state": "open"}}}
	for k, v := range extra {
		body[k] = v
	}
	res := r.app.Owner.Write("POST", "/nodes", body)
	if res.Status != 201 {
		t.Fatalf("node: %d %s", res.Status, res.Raw)
	}
	return res.Body["id"].(string)
}

func (r *rig) st(t *testing.T, id string) m {
	t.Helper()
	res := r.app.Owner.Get("/nodes/" + id + "/status")
	if res.Status != 200 {
		t.Fatalf("status: %d %s", res.Status, res.Raw)
	}
	return res.Body
}

func (r *rig) drain() []status.StatusChanged {
	var out []status.StatusChanged
	for {
		select {
		case e := <-r.sub.C:
			out = append(out, e.Payload.(status.StatusChanged))
		default:
			return out
		}
	}
}

func TestDefaultChecksAndFirstRound(t *testing.T) {
	r := newRig(t)
	id := r.node(t, "sim-ds925", "10.99.1.20", nil)
	if s := r.st(t, id); s["state"] != "unknown" || s["reason"] != "never_checked" || s["reason_text"] != "Not checked yet" {
		t.Fatalf("before any round: %v", s)
	}
	r.round(t)
	s := r.st(t, id)
	if s["state"] != "online" {
		t.Fatalf("after the first round: %v", s)
	}
	checks := s["checks"].([]any)
	if len(checks) != 2 {
		t.Fatalf("default set is ICMP + one TCP check per service: %v", checks)
	}
	icmp, tcp := checks[0].(m), checks[1].(m)
	if icmp["kind"] != "icmp" || icmp["critical"] != true || tcp["kind"] != "tcp" || tcp["port"].(float64) != 443 || tcp["critical"] != false || icmp["last_ok"] != true {
		t.Fatalf("ICMP is the only critical check by default: %v", checks)
	}
	if got := r.app.Owner.Get("/nodes?status=online").Body["total"].(float64); got != 1 {
		t.Fatalf("the inventory list filter sees the shown state: %v", got)
	}
	evs := r.drain()
	if len(evs) != 1 || evs[0].To != "online" || evs[0].From != "unknown" {
		t.Fatalf("node.status.changed on the bus: %+v", evs)
	}
}

func TestOfflineAfterThresholdThenRecoveryAndDegraded(t *testing.T) {
	r := newRig(t)
	id := r.node(t, "sw", "10.99.1.5", nil)
	r.round(t)
	r.drain()
	r.lab.SetDown("10.99.1.5", true)
	r.rounds(t, 2)
	if s := r.st(t, id); s["state"] != "online" {
		t.Fatalf("two failures are not enough: %v", s)
	}
	r.round(t)
	s := r.st(t, id)
	if s["state"] != "offline" || s["reason"] != "icmp_timeout" || s["reason_text"] != "No reply to ping" {
		t.Fatalf("third failure confirms offline: %v", s)
	}
	if evs := r.drain(); len(evs) != 1 || evs[0].From != "online" || evs[0].To != "offline" || evs[0].Reason != "icmp_timeout" {
		t.Fatalf("event: %+v", evs)
	}
	r.lab.SetDown("10.99.1.5", false)
	r.round(t)
	if r.st(t, id)["state"] != "offline" {
		t.Fatal("one good result is not a recovery")
	}
	r.round(t)
	if r.st(t, id)["state"] != "online" {
		t.Fatalf("two good results recover: %v", r.st(t, id))
	}
	// a non-critical TCP check failing makes the node degraded, never offline
	r.lab.ClosePort("10.99.1.5", 443, true)
	r.rounds(t, 2)
	s = r.st(t, id)
	if s["state"] != "degraded" || s["reason_text"] != "Service port 443 not answering" {
		t.Fatalf("degraded: %v", s)
	}
	// a slow ping is degraded too
	r.lab.ClosePort("10.99.1.5", 443, false)
	r.lab.SetLatency("10.99.1.5", 450*time.Millisecond)
	r.rounds(t, 2)
	if s := r.st(t, id); s["state"] != "degraded" || s["reason"] != "icmp_latency_high" {
		t.Fatalf("slow ping: %v", s)
	}
}

func TestHistoryUptimeAndLatency(t *testing.T) {
	r := newRig(t)
	id := r.node(t, "sw", "10.99.1.5", nil)
	r.rounds(t, 4) // 2 minutes up
	r.lab.SetDown("10.99.1.5", true)
	r.rounds(t, 5) // confirmed offline on the third, so ~1 minute of outage
	h := r.app.Owner.Get("/nodes/" + id + "/status/history")
	items := h.Body["items"].([]any)
	if len(items) != 2 || items[0].(m)["state"] != "online" || items[1].(m)["state"] != "offline" || items[1].(m)["ended_at"] != nil {
		t.Fatalf("history: %s", h.Raw)
	}
	if items[0].(m)["duration_seconds"].(float64) < 100 {
		t.Fatalf("durations: %s", h.Raw)
	}
	u := r.app.Owner.Get("/status/uptime?nodeIds=" + id).Body["items"].(m)[id].(m)
	v, _ := u["24h"].(float64)
	if v <= 0 || v >= 100 {
		t.Fatalf("uptime is a percentage below 100 after an outage: %v", u)
	}
	lat := r.app.Owner.Get("/nodes/" + id + "/status/latency?step=60")
	pts := lat.Body["items"].([]any)
	if len(pts) == 0 {
		t.Fatalf("latency points: %s", lat.Raw)
	}
	var loss float64
	for _, p := range pts {
		loss += p.(m)["lossPct"].(float64)
	}
	if loss == 0 {
		t.Fatalf("lost pings show up as loss: %s", lat.Raw)
	}
	if got := r.app.Owner.Get("/status/uptime?nodeIds=" + strings.Repeat("a,", 201)); got.Status != 422 {
		t.Fatalf("at most 200 ids: %d", got.Status)
	}
}

func TestMaintenanceWindowHidesOutageAndDoesNotCountAgainstUptime(t *testing.T) {
	r := newRig(t)
	id := r.node(t, "sw", "10.99.1.5", m{"tags": []string{"core"}})
	r.round(t)
	now := r.app.Now
	w := r.app.Owner.Write("POST", "/maintenance", m{"scope_type": "tag", "scope_value": "core", "kind": "once", "starts_at": now.Add(time.Minute), "ends_at": now.Add(10 * time.Minute), "note": "firmware"})
	if w.Status != 201 || w.Body["state"] != "scheduled" {
		t.Fatalf("create window: %d %s", w.Status, w.Raw)
	}
	r.lab.SetDown("10.99.1.5", true)
	r.rounds(t, 3) // inside the window, outage is confirmed underneath but hidden
	s := r.st(t, id)
	if s["state"] != "maintenance" {
		t.Fatalf("maintenance wins while the window runs: %v", s)
	}
	r.app.Now = now.Add(11 * time.Minute) // the window is over
	r.keepAlive(t)
	if _, err := r.eng.Round(r.ctx); err != nil {
		t.Fatal(err)
	}
	if s := r.st(t, id); s["state"] != "offline" {
		t.Fatalf("the real state shows again after the window: %v", s)
	}
	ended := r.app.Owner.Write("POST", "/maintenance/"+w.Body["id"].(string)+"/end", nil)
	if ended.Status != 200 || ended.Body["state"] != "ended" {
		t.Fatalf("end: %d %s", ended.Status, ended.Raw)
	}
	if d := r.app.Owner.Write("DELETE", "/maintenance/"+w.Body["id"].(string), nil); d.Status != 204 {
		t.Fatalf("delete: %d", d.Status)
	}
	for name, body := range map[string]m{
		"scope_type":       {"scope_type": "rack", "scope_value": "x", "kind": "once"},
		"ends_at":          {"scope_type": "tag", "scope_value": "core", "kind": "once", "starts_at": now, "ends_at": now.Add(-time.Hour)},
		"cron":             {"scope_type": "tag", "scope_value": "core", "kind": "recurring", "cron": "61 * * * *", "duration_minutes": 30},
		"duration_minutes": {"scope_type": "tag", "scope_value": "core", "kind": "recurring", "cron": "0 3 * * 0", "duration_minutes": 0},
		"scope_value":      {"scope_type": "node", "scope_value": "00000000-0000-0000-0000-000000000000", "kind": "recurring", "cron": "0 3 * * 0", "duration_minutes": 60},
	} {
		if x := r.app.Owner.Write("POST", "/maintenance", body); x.Status != 422 || !strings.Contains(x.Raw, name) {
			t.Errorf("%s: %d %s", name, x.Status, x.Raw)
		}
	}
	if x := r.app.User("Viewer", "all").Write("POST", "/maintenance", m{"scope_type": "tag", "scope_value": "core", "kind": "recurring", "cron": "0 3 * * 0", "duration_minutes": 60}); x.Status != 403 {
		t.Fatalf("Viewer is read-only: %d", x.Status)
	}
}

func TestRecurringWindowUsesTheOrganisationTimeZone(t *testing.T) {
	r := newRig(t)
	id := r.node(t, "sw", "10.99.1.5", nil)
	r.app.Owner.Write("POST", "/maintenance", m{"scope_type": "node", "scope_value": id, "kind": "recurring", "cron": "0 3 * * *", "duration_minutes": 60})
	r.app.Owner.Write("PATCH", "/settings", m{"values": m{"organisation.time_zone": "Asia/Ho_Chi_Minh"}}) // UTC+7
	// 20:30 UTC is 03:30 in Ho Chi Minh: inside the 03:00-04:00 slot
	r.app.Now = time.Date(2026, 11, 1, 20, 30, 0, 0, time.UTC)
	r.keepAlive(t)
	if _, err := r.eng.Round(r.ctx); err != nil {
		t.Fatal(err)
	}
	if s := r.st(t, id); s["state"] != "maintenance" {
		t.Fatalf("inside the slot: %v", s)
	}
	r.app.Now = time.Date(2026, 11, 1, 22, 0, 0, 0, time.UTC) // 05:00 local
	r.keepAlive(t)
	r.round(t)
	if s := r.st(t, id); s["state"] == "maintenance" {
		t.Fatalf("outside the slot: %v", s)
	}
}

func TestChildOfADownParentIsUnreachableAndPoweredOffIsNotAnOutage(t *testing.T) {
	r := newRig(t)
	host := r.node(t, "sim-esxi-01", "10.99.1.30", nil)
	vm := r.node(t, "sim-vm-web-01", "10.99.1.31", m{"host_id": host})
	r.round(t)
	r.lab.SetDown("10.99.1.30", true)
	r.lab.SetDown("10.99.1.31", true)
	r.rounds(t, 3)
	h, v := r.st(t, host), r.st(t, vm)
	if h["state"] != "offline" || h["reason"] != "icmp_timeout" {
		t.Fatalf("host: %v", h)
	}
	if v["state"] != "offline" || v["reason"] != "parent_down" || v["reason_text"] != "Unreachable (parent down)" || len(v["flags"].([]any)) != 1 || v["flags"].([]any)[0] != "unreachable" {
		t.Fatalf("child: %v", v)
	}
	sum := r.app.Owner.Get("/status/summary").Body
	if sum["offline"].(float64) != 2 || sum["unreachable"].(float64) != 1 {
		t.Fatalf("summary: %v", sum)
	}
	// the host comes back: the child stops being "unreachable" without waiting for its own next check
	r.lab.SetDown("10.99.1.30", false)
	r.rounds(t, 2)
	if v := r.st(t, vm); v["reason"] == "parent_down" {
		t.Fatalf("child follows its parent: %v", v)
	}
	// a hypervisor says the VM is switched off: offline, but not an outage
	if err := r.eng.SetPower(r.ctx, vm, "off"); err != nil {
		t.Fatal(err)
	}
	r.round(t)
	v = r.st(t, vm)
	if v["state"] != "offline" || v["reason"] != "powered_off" || v["reason_text"] != "Powered off" || len(v["flags"].([]any)) != 0 {
		t.Fatalf("powered off: %v", v)
	}
	if got := r.app.Owner.Get("/status/summary").Body["powered_off"].(float64); got != 1 {
		t.Fatalf("powered_off count: %v", got)
	}
	u := r.app.Owner.Get("/status/uptime?nodeIds=" + vm).Body["items"].(m)[vm].(m)["24h"]
	if u == nil {
		return // nothing measurable is also fine: the outage period is excluded
	}
	if u.(float64) < 1 {
		t.Fatalf("a powered-off period must not count as downtime: %v", u)
	}
}

func TestConnectorHealthSignalMakesDegradedAndOverridesChangeWhatIsCritical(t *testing.T) {
	r := newRig(t)
	id := r.node(t, "sim-truenas", "10.99.1.40", nil)
	r.round(t)
	if err := r.eng.SetHealth(r.ctx, id, false, "Pool tank degraded"); err != nil {
		t.Fatal(err)
	}
	r.rounds(t, 2)
	if s := r.st(t, id); s["state"] != "degraded" || s["reason_text"] != "Pool tank degraded" {
		t.Fatalf("health signal: %v", s)
	}
	_ = r.eng.SetHealth(r.ctx, id, true, "")
	r.rounds(t, 2)
	if s := r.st(t, id); s["state"] != "online" {
		t.Fatalf("healthy again: %v", s)
	}
	// make the HTTPS check critical: closing the port now means offline
	put := r.app.Owner.Write("PUT", "/nodes/"+id+"/checks/tcp/443", m{"critical": true})
	if put.Status != 200 || put.Body["checks"].([]any)[1].(m)["critical"] != true {
		t.Fatalf("override: %d %s", put.Status, put.Raw)
	}
	r.lab.ClosePort("10.99.1.40", 443, true)
	r.rounds(t, 3)
	if s := r.st(t, id); s["state"] != "offline" {
		t.Fatalf("critical TCP check: %v", s)
	}
	// disabling the check removes it from the set
	r.app.Owner.Write("PUT", "/nodes/"+id+"/checks/tcp/443", m{"disabled": true})
	r.rounds(t, 2)
	if s := r.st(t, id); s["state"] != "online" {
		t.Fatalf("disabled check: %v", s)
	}
	if x := r.app.Owner.Write("PUT", "/nodes/"+id+"/checks/tcp/443", m{"interval_seconds": 5}); x.Status != 422 {
		t.Fatalf("interval range: %d", x.Status)
	}
	if x := r.app.User("Viewer", "all").Write("PUT", "/nodes/"+id+"/checks/tcp/443", m{"critical": false}); x.Status != 403 {
		t.Fatalf("Viewer: %d", x.Status)
	}
}

func TestNodesWithoutAnAddressAreNotMonitoredAndScopeIsRespected(t *testing.T) {
	r := newRig(t)
	body := m{"name": "paper-switch", "type": "switch"}
	id := r.app.Owner.Write("POST", "/nodes", body).Body["id"].(string)
	r.round(t)
	if s := r.st(t, id); s["state"] != "unknown" || s["reason"] != "not_monitored" || s["reason_text"] != "Not monitored" || len(s["checks"].([]any)) != 0 {
		t.Fatalf("no address: %v", s)
	}
	r.app.Owner.Write("POST", "/zones", m{"name": "Remote"})
	r.app.Owner.Write("POST", "/zones", m{"name": "Servers"})
	a := r.node(t, "srv-a", "10.99.2.1", m{"zone": "Servers"})
	b := r.node(t, "rem-b", "10.98.2.1", m{"zone": "Remote"})
	r.round(t)
	sc := r.app.User("Operator", "zone:Servers")
	if x := sc.Get("/nodes/" + a + "/status"); x.Status != 200 {
		t.Fatalf("own zone: %d", x.Status)
	}
	if x := sc.Get("/nodes/" + b + "/status"); x.Status != 404 {
		t.Fatalf("other zone is invisible: %d", x.Status)
	}
	if got := sc.Get("/status/summary").Body["total"].(float64); got != 1 {
		t.Fatalf("summary counts only the zone: %v", got)
	}
	u := sc.Get("/status/uptime?nodeIds=" + a + "," + b).Body["items"].(m)
	if _, ok := u[b]; ok || len(u) != 1 {
		t.Fatalf("uptime leaves out invisible nodes: %v", u)
	}
}

func TestFirstChecksAreSpreadAcrossTheInterval(t *testing.T) {
	r := newRig(t)
	for i := 0; i < 90; i++ {
		r.app.Owner.Write("POST", "/nodes", m{"name": "n" + strings.Repeat("x", i%3) + string(rune('a'+i/26)) + string(rune('a'+i%26)), "type": "server", "ips": []string{"10.98." + string(rune('0'+i/10)) + "." + string(rune('0'+i%10))}})
	}
	r.round(t)
	rows, err := r.app.Pool.Query(r.ctx, `SELECT extract(second from next_check_at)::int, count(*) FROM node_status GROUP BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	most, total := 0, 0
	for rows.Next() {
		var sec, n int
		_ = rows.Scan(&sec, &n)
		total += n
		if n > most {
			most = n
		}
	}
	if total != 90 || most > 12 {
		t.Fatalf("jitter must spread %d checks (the busiest second has %d)", total, most)
	}
}

func TestDashboardSummary(t *testing.T) {
	r := newRig(t)
	d0 := r.app.Owner.Get("/dashboard/summary")
	if d0.Status != 200 || d0.Body["empty"] != true || d0.Body["tab_title"] != "Dashboard" || len(d0.Body["problems"].([]any)) != 0 {
		t.Fatalf("empty state: %d %s", d0.Status, d0.Raw)
	}
	a := r.node(t, "sw-a", "10.99.3.1", nil)
	r.node(t, "sw-b", "10.99.3.2", nil)
	vm := r.node(t, "vm-c", "10.99.3.3", nil)
	r.round(t)
	r.lab.SetDown("10.99.3.1", true)
	r.rounds(t, 3)
	r.lab.SetDown("10.99.3.2", true)
	r.rounds(t, 3)
	if err := r.eng.SetPower(r.ctx, vm, "off"); err != nil {
		t.Fatal(err)
	}
	r.round(t)
	d := r.app.Owner.Get("/dashboard/summary").Body
	tiles := d["counts"].(m)
	if tiles["total"].(float64) != 3 || tiles["offline"].(float64) != 3 || tiles["powered_off"].(float64) != 1 {
		t.Fatalf("tiles: %v", tiles)
	}
	probs := d["problems"].([]any)
	if len(probs) != 2 || probs[0].(m)["node_id"] != a || probs[0].(m)["severity"] != "critical" || probs[0].(m)["message"] != "No reply to ping" || probs[0].(m)["duration_seconds"].(float64) <= probs[1].(m)["duration_seconds"].(float64) {
		t.Fatalf("problems: longest first, powered-off excluded: %v", probs)
	}
	if d["tab_title"] != "(2) Dashboard" || d["by_type"].([]any)[0].(m)["label"] != "Server" || d["by_type"].([]any)[0].(m)["count"].(float64) != 3 || len(d["by_zone"].([]any)) == 0 {
		t.Fatalf("tab title and breakdowns: %v", d)
	}
	if len(d["audit_highlights"].([]any)) == 0 {
		t.Fatal("an Owner sees audit highlights")
	}
	vw := r.app.User("Viewer", "all").Get("/dashboard/summary").Body
	if vw["counts"].(m)["total"].(float64) != 3 {
		t.Fatalf("viewer: %v", vw)
	}
	if hl := r.app.User("Operator", "zone:Nowhere").Get("/dashboard/summary"); hl.Status != 200 || hl.Body["empty"] != true {
		t.Fatalf("a zone-scoped person sees only their zone: %s", hl.Raw)
	}
}

func TestTheCheckerDoesNotCrashBeforeSetup(t *testing.T) {
	pool := dbtest.Pool(t) // no organisation yet: the first start of a fresh install
	eng := status.NewEngine(pool, status.NewLab(), nil, settings.New(pool), nil, nil)
	if _, err := eng.Round(context.Background()); err != nil {
		t.Fatalf("a round before setup must simply find nothing to do: %v", err)
	}
}

func TestMetricsOverviewShowsLatencyLossUptimeAndSparkline(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	a := r.node(t, "sim-fast", "10.99.8.1", nil)
	r.node(t, "sim-lossy", "10.99.8.2", nil)
	r.lab.SetLatency("10.99.8.1", 40*time.Millisecond)
	r.rounds(t, 4)
	r.lab.SetDown("10.99.8.2", true)
	r.rounds(t, 4)
	ov := o.Get("/metrics/overview?limit=50")
	if ov.Status != 200 || ov.Body["total"].(float64) != 2 {
		t.Fatalf("overview: %d %s", ov.Status, ov.Raw)
	}
	items := ov.Body["items"].([]any)
	fast, lossy := items[0].(m), items[1].(m)
	if fast["name"] != "sim-fast" || fast["latency_ms"].(float64) != 40 || fast["avg_ms"].(float64) != 40 || fast["loss_pct"].(float64) != 0 || fast["samples"].(float64) < 4 {
		t.Fatalf("fast: %v", fast)
	}
	if len(fast["spark"].([]any)) != 24 || fast["spark"].([]any)[23] == nil {
		t.Fatalf("sparkline has 24 hourly points, the newest filled: %v", fast["spark"])
	}
	if lossy["loss_pct"].(float64) <= 0 || lossy["loss_pct"].(float64) >= 100 {
		t.Fatalf("lossy: %v", lossy)
	}
	if got := o.Get("/metrics/overview?q=lossy").Body["total"].(float64); got != 1 {
		t.Fatalf("search: %v", got)
	}
	if got := o.Get("/metrics/overview?status=offline").Body["total"].(float64); got != 1 {
		t.Fatalf("status filter: %v", got)
	}
	_ = a
	if x := r.app.User("Operator", "zone:Nowhere").Get("/metrics/overview"); x.Status != 200 || x.Body["total"].(float64) != 0 {
		t.Fatalf("a zone-scoped person sees only their zone: %s", x.Raw)
	}
}
