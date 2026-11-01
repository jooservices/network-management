package discovery_test

import (
	"context"
	"log/slog"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/catalog"
	"github.com/jooservices/network-management/internal/discovery"
	"github.com/jooservices/network-management/internal/discovery/fingerprint"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apptest"
	"github.com/jooservices/network-management/internal/settings"
	"github.com/jooservices/network-management/internal/status"
)

type m = map[string]any

type rig struct {
	app *apptest.App
	svc *discovery.Service
	lab *status.LabProber
	obs *discovery.LabObserver
}

func newRig(t *testing.T) *rig {
	t.Helper()
	r := &rig{lab: status.NewLab(), obs: discovery.NewLabObserver()}
	r.app = apptest.New(t, func(api chi.Router, a *apptest.App) {
		inv := inventory.New(a.Pool, nil)
		inv.Routes(api)
		set := settings.New(a.Pool)
		set.Routes(api)
		cat := catalog.New(a.Pool)
		if _, err := cat.LoadPack(context.Background()); err != nil {
			t.Fatal(err)
		}
		r.svc = discovery.New(a.Pool, nil, inv, set, r.lab, slog.New(slog.NewTextHandler(os.Stderr, nil)))
		r.svc.SetNow(a.Clock)
		r.svc.SetObserver(r.obs)
		r.svc.SetNeighbours(discovery.NewLabNeighbours([]discovery.Neighbour{{IP: "10.99.7.10", MAC: "00:11:32:aa:bb:cc"}}))
		r.svc.Routes(api)
	})
	return r
}

func (r *rig) target(t *testing.T, body m) m {
	t.Helper()
	b := m{"name": "lab", "zone": "Unassigned", "cidrs": []string{"10.99.7.0/29"}, "schedule_kind": "interval", "every_minutes": 360}
	for k, v := range body {
		b[k] = v
	}
	res := r.app.Owner.Write("POST", "/discovery/targets", b)
	if res.Status != 201 {
		t.Fatalf("target: %d %s", res.Status, res.Raw)
	}
	return res.Body
}

func (r *rig) waitRun(t *testing.T, id string) m {
	t.Helper()
	for i := 0; i < 100; i++ {
		x := r.app.Owner.Get("/discovery/runs/" + id)
		if s, _ := x.Body["state"].(string); s != "running" && s != "queued" && s != "" {
			return x.Body
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("the run did not finish")
	return nil
}

func TestTargetValidationAndSuggestions(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	if x := o.Write("POST", "/discovery/targets", m{}); x.Status != 422 || !strings.Contains(x.Raw, "name") || !strings.Contains(x.Raw, "cidrs") {
		t.Fatalf("required: %d %s", x.Status, x.Raw)
	}
	if x := o.Write("POST", "/discovery/targets", m{"name": "x", "zone": "Unassigned", "cidrs": []string{"not-a-cidr"}}); x.Status != 422 || !strings.Contains(x.Raw, "cidrs") {
		t.Fatalf("cidr: %d %s", x.Status, x.Raw)
	}
	if x := o.Write("POST", "/discovery/targets", m{"name": "x", "zone": "Nowhere", "cidrs": []string{"10.0.0.0/24"}}); x.Status != 422 || !strings.Contains(x.Raw, "zone") {
		t.Fatalf("zone: %d %s", x.Status, x.Raw)
	}
	tg := r.target(t, nil)
	if tg["enabled"] != true || tg["max_concurrent"].(float64) != 64 || tg["packets_per_second"].(float64) != 200 || tg["next_run_at"] == nil {
		t.Fatalf("defaults and next run: %v", tg)
	}
	id := tg["id"].(string)
	if x := o.Write("PATCH", "/discovery/targets/"+id, m{"name": "renamed"}); x.Status != 200 && x.Status != 428 {
		t.Fatalf("patch: %d %s", x.Status, x.Raw)
	}
	if x := o.Get("/discovery/targets/suggestions"); x.Status != 200 {
		t.Fatalf("suggestions: %d", x.Status)
	}
	if x := o.Write("DELETE", "/discovery/targets/"+id, nil); x.Status != 204 {
		t.Fatalf("delete: %d", x.Status)
	}
}

func TestRunFindsHostsRecognisesThemAndQueuesTheRest(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	// 10.99.7.1 answers and says it is a DrayTek Vigor 3912S; 10.99.7.2 only answers to ping
	r.obs.Set("10.99.7.1", fingerprint.Observation{SysObjectID: "1.3.6.1.4.1.7367.1", SysDescr: "DrayTek Vigor3912S DrayOS 4.4.7", OpenPorts: []int{22, 443}})
	r.lab.SetDown("10.99.7.3", true)
	r.lab.SetDown("10.99.7.4", true)
	r.lab.SetDown("10.99.7.5", true)
	r.lab.SetDown("10.99.7.6", true)
	tg := r.target(t, nil)
	run := o.Write("POST", "/discovery/targets/"+tg["id"].(string)+"/run", nil)
	if run.Status != 202 {
		t.Fatalf("run now: %d %s", run.Status, run.Raw)
	}
	done := r.waitRun(t, run.Body["id"].(string))
	if done["state"] != "succeeded" || done["hosts_alive"].(float64) < 2 {
		t.Fatalf("run: %v", done)
	}
	hosts := o.Get("/discovery/runs/" + run.Body["id"].(string) + "/hosts").Body["items"].([]any)
	if done["hosts_new"].(float64) < 1 {
		t.Fatalf("the recognised host is added: %v hosts=%v", done, hosts)
	}
	if len(hosts) < 2 {
		t.Fatalf("per-host outcomes: %v", hosts)
	}
	n := o.Get("/nodes?q=10.99.7.1").Body
	if n["total"].(float64) != 1 {
		t.Fatalf("node created: %v", n)
	}
	node := n["items"].([]any)[0].(m)
	if node["vendor"] != "draytek" || node["origin"] != "discovery" {
		t.Fatalf("identity applied from the catalog slugs: %v", node)
	}
	q := o.Get("/discovery/candidates")
	if q.Status != 200 || q.Body["tab_counts"] == nil {
		t.Fatalf("queue: %s", q.Raw)
	}
	// a second run on the same network adds nothing
	again := o.Write("POST", "/discovery/targets/"+tg["id"].(string)+"/run", nil)
	d2 := r.waitRun(t, again.Body["id"].(string))
	if d2["hosts_new"].(float64) != 0 {
		t.Fatalf("no duplicates on the second run: %v", d2)
	}
}

func TestOneRunPerTargetAndCancel(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	tg := r.target(t, nil)
	r.svc.BlockRuns()
	first := o.Write("POST", "/discovery/targets/"+tg["id"].(string)+"/run", nil)
	if first.Status != 202 {
		t.Fatalf("first: %d %s", first.Status, first.Raw)
	}
	if x := o.Write("POST", "/discovery/targets/"+tg["id"].(string)+"/run", nil); x.Status != 409 || x.Code() != "run_in_progress" {
		t.Fatalf("second start: %d %s", x.Status, x.Raw)
	}
	c := o.Write("POST", "/discovery/runs/"+first.Body["id"].(string)+"/cancel", nil)
	if c.Status != 200 {
		t.Fatalf("cancel: %d %s", c.Status, c.Raw)
	}
	r.svc.ReleaseRuns()
	if done := r.waitRun(t, first.Body["id"].(string)); done["state"] != "cancelled" {
		t.Fatalf("cancelled: %v", done)
	}
}

func TestReviewQueueAcceptIgnoreAndAddByIP(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	r.obs.Set("10.99.7.10", fingerprint.Observation{SysDescr: "something unknown", OpenPorts: []int{80}})
	p := o.Write("POST", "/discovery/probe", m{"ip": "10.99.7.10", "zone": "Unassigned"})
	if p.Status != 200 || p.Body["ip"] != "10.99.7.10" || p.Body["mac"] != "00:11:32:aa:bb:cc" {
		t.Fatalf("probe: %d %s", p.Status, p.Raw)
	}
	if x := o.Write("POST", "/discovery/probe", m{"ip": "nope"}); x.Status != 422 {
		t.Fatalf("bad ip: %d", x.Status)
	}
	r.lab.SetDown("10.99.7.99", true)
	if x := o.Write("POST", "/discovery/probe", m{"ip": "10.99.7.99"}); x.Status != 422 || x.Code() != "host_unreachable" {
		t.Fatalf("nobody home: %d %s", x.Status, x.Raw)
	}
	id := p.Body["id"].(string)
	acc := o.Write("POST", "/discovery/candidates/"+id+"/accept", m{"name": "mystery-box", "type": "server"})
	if acc.Status != 201 || acc.Body["name"] != "mystery-box" || acc.Body["type"] != "server" {
		t.Fatalf("accept: %d %s", acc.Status, acc.Raw)
	}
	if left := o.Get("/discovery/candidates").Body["items"].([]any); len(left) != 0 {
		t.Fatalf("accepted candidates leave the queue: %v", left)
	}
	r.obs.Set("10.99.7.11", fingerprint.Observation{SysDescr: "another"})
	p2 := o.Write("POST", "/discovery/probe", m{"ip": "10.99.7.11"})
	if p2.Status != 200 {
		t.Fatalf("probe 2: %d %s", p2.Status, p2.Raw)
	}
	ig := o.Write("POST", "/discovery/candidates/"+p2.Body["id"].(string)+"/ignore", m{"by": "ip"})
	if ig.Status != 200 || ig.Body["tab"] != "ignored" {
		t.Fatalf("ignore: %d %s", ig.Status, ig.Raw)
	}
	if x := o.Write("POST", "/discovery/candidates/"+p2.Body["id"].(string)+"/accept", nil); x.Status != 409 {
		t.Fatalf("ignored cannot be accepted: %d", x.Status)
	}
	pid := p2.Body["id"].(string)
	if x := o.Write("POST", "/discovery/candidates/"+pid+"/unignore", nil); x.Status != 200 || x.Body["tab"] != "unrecognised" {
		t.Fatalf("unignore puts the host back in the queue: %d %s", x.Status, x.Raw)
	}
	if x := o.Write("POST", "/discovery/candidates/"+pid+"/unignore", nil); x.Status != 409 {
		t.Fatalf("a host that is not ignored cannot be un-ignored: %d", x.Status)
	}
	if x := o.Write("POST", "/discovery/candidates/"+pid+"/accept", nil); x.Status != 201 {
		t.Fatalf("an un-ignored host can be accepted: %d %s", x.Status, x.Raw)
	}
	// merge into an existing device
	node := o.Write("POST", "/nodes", m{"name": "existing", "type": "server"}).Body["id"].(string)
	r.obs.Set("10.99.7.12", fingerprint.Observation{SysDescr: "third"})
	p3 := o.Write("POST", "/discovery/probe", m{"ip": "10.99.7.12"})
	mg := o.Write("POST", "/discovery/candidates/"+p3.Body["id"].(string)+"/merge", m{"node_id": node})
	if mg.Status != 200 {
		t.Fatalf("merge: %d %s", mg.Status, mg.Raw)
	}
	got := o.Get("/nodes/" + node).Body
	ips := got["ips"].([]any)
	if len(ips) != 1 || ips[0].(m)["ip"] != "10.99.7.12" {
		t.Fatalf("the address moved onto the existing device: %v", got)
	}
}

func TestPermissionsAndScope(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	tg := r.target(t, nil)
	viewer := r.app.User("Viewer", "all")
	if x := viewer.Get("/discovery/targets"); x.Status != 200 {
		t.Fatalf("Viewer reads: %d", x.Status)
	}
	if x := viewer.Write("POST", "/discovery/targets", m{"name": "n", "zone": "Unassigned", "cidrs": []string{"10.1.0.0/24"}}); x.Status != 403 {
		t.Fatalf("Viewer cannot create: %d", x.Status)
	}
	if x := viewer.Write("POST", "/discovery/targets/"+tg["id"].(string)+"/run", nil); x.Status != 403 {
		t.Fatalf("Viewer cannot run: %d", x.Status)
	}
	o.Write("POST", "/zones", m{"name": "Servers"})
	scoped := r.app.User("Operator", "zone:Servers")
	if x := scoped.Get("/discovery/targets/" + tg["id"].(string)); x.Status != 404 {
		t.Fatalf("a target in another zone is invisible: %d", x.Status)
	}
	if got := scoped.Get("/discovery/targets").Body["items"].([]any); len(got) != 0 {
		t.Fatalf("list hides it: %v", got)
	}
}
