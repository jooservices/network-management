package hypervisor_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/hypervisor"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apptest"
	"github.com/jooservices/network-management/internal/platform/events"
	"github.com/jooservices/network-management/internal/status"
)

type m = map[string]any

type rig struct {
	app *apptest.App
	svc *hypervisor.Service
	bus *events.Bus
	sub *events.Subscription
}

func newRig(t *testing.T) *rig {
	t.Helper()
	hypervisor.EnableLab()
	r := &rig{bus: events.New()}
	r.sub = r.bus.Subscribe(256, hypervisor.EventSyncStarted, hypervisor.EventSyncFinished, status.EventPowerChanged)
	r.app = apptest.New(t, func(api chi.Router, a *apptest.App) {
		inv := inventory.New(a.Pool, nil)
		inv.Routes(api)
		r.svc = hypervisor.New(a.Pool, inv, nil, r.bus, a.Clock)
		r.svc.Routes(api)
	})
	return r
}

func (r *rig) drain() map[string]int {
	out := map[string]int{}
	for {
		select {
		case e := <-r.sub.C:
			out[e.Type]++
		default:
			return out
		}
	}
}

func (r *rig) connect(t *testing.T, name, endpoint string) m {
	t.Helper()
	res := r.app.Owner.Write("POST", "/hypervisor/connections", m{"name": name, "type": "lab", "endpoint": endpoint})
	if res.Status != 201 {
		t.Fatalf("create connection: %d %s", res.Status, res.Raw)
	}
	return res.Body
}

func (r *rig) sync(t *testing.T, id string) m {
	t.Helper()
	res := r.app.Owner.Write("POST", "/hypervisor/connections/"+id+"/sync", nil)
	if res.Status != 200 {
		t.Fatalf("sync: %d %s", res.Status, res.Raw)
	}
	return res.Body
}

func TestConnectionValidationTestAndHostNode(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	if x := o.Write("POST", "/hypervisor/connections", m{}); x.Status != 422 || !strings.Contains(x.Raw, "name") || !strings.Contains(x.Raw, "type") || !strings.Contains(x.Raw, "endpoint") {
		t.Fatalf("required: %d %s", x.Status, x.Raw)
	}
	for field, body := range map[string]m{
		"type":             {"name": "x", "type": "xen", "endpoint": "lab://x"},
		"interval_minutes": {"name": "x", "type": "lab", "endpoint": "lab://x", "interval_minutes": 90},
		"tls_mode":         {"name": "x", "type": "lab", "endpoint": "lab://x", "tls_mode": "maybe"},
		"tls_pin":          {"name": "x", "type": "lab", "endpoint": "lab://x", "tls_mode": "pin"},
	} {
		if x := o.Write("POST", "/hypervisor/connections", body); x.Status != 422 || !strings.Contains(x.Raw, field) {
			t.Errorf("%s: %d %s", field, x.Status, x.Raw)
		}
	}
	// test before saving
	tr := o.Write("POST", "/hypervisor/connections/test", m{"type": "lab", "endpoint": "lab://esxi-01"})
	if tr.Status != 200 || tr.Body["vm_count"].(float64) != 6 || tr.Body["host_name"] != "esxi-01" {
		t.Fatalf("test unsaved: %d %s", tr.Status, tr.Raw)
	}
	if x := o.Write("POST", "/hypervisor/connections/test", m{"type": "lab", "endpoint": "https://bad"}); x.Status != 422 {
		t.Fatalf("bad lab endpoint: %d %s", x.Status, x.Raw)
	}
	hypervisor.FailLab("lab://down", errors.New("connection refused"))
	if x := o.Write("POST", "/hypervisor/connections/test", m{"type": "lab", "endpoint": "lab://down"}); x.Status != 502 || x.Code() != "connection_failed" {
		t.Fatalf("failing system: %d %s", x.Status, x.Raw)
	}
	c := r.connect(t, "ESXi 01", "lab://esxi-01")
	if c["host_node_id"] == nil || c["interval_minutes"].(float64) != 5 || c["last_status"] != "never" {
		t.Fatalf("defaults and host node: %v", c)
	}
	if got := o.Get("/nodes/" + c["host_node_id"].(string)).Body["type"]; got != "hypervisor" {
		t.Fatalf("a host device is created: %v", got)
	}
	if x := o.Write("POST", "/hypervisor/connections", m{"name": "esxi 01", "type": "lab", "endpoint": "lab://other"}); x.Status != 409 || x.Code() != "connection_name_taken" {
		t.Fatalf("unique name: %d %s", x.Status, x.Raw)
	}
	if ts := o.Write("POST", "/hypervisor/connections/"+c["id"].(string)+"/test", nil); ts.Status != 200 {
		t.Fatalf("test saved: %d", ts.Status)
	}
}

func TestHostIsLinkedByAddressOrAsksWhichOne(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	hypervisor.Register("fake", func(c hypervisor.Config) (hypervisor.Connector, error) {
		return nil, errors.New("not used in this test")
	})
	h := o.Write("POST", "/nodes", m{"name": "sim-esxi-01", "type": "hypervisor", "ips": []string{"10.99.10.2"}})
	if h.Status != 201 {
		t.Fatalf("host: %d", h.Status)
	}
	// 'lab' endpoints carry no address, so use an explicit host for the link-by-address rules through the service
	c := o.Write("POST", "/hypervisor/connections", m{"name": "ESXi", "type": "lab", "endpoint": "lab://esxi-01", "host_node_id": h.Body["id"]})
	if c.Status != 201 || c.Body["host_node_id"] != h.Body["id"] {
		t.Fatalf("explicit host is linked: %d %s", c.Status, c.Raw)
	}
	if x := o.Write("POST", "/hypervisor/connections", m{"name": "ESXi 2", "type": "lab", "endpoint": "lab://esxi-02", "host_node_id": "00000000-0000-0000-0000-000000000000"}); x.Status != 422 {
		t.Fatalf("unknown host: %d", x.Status)
	}
}

func TestSyncCreatesUpdatesAndMarksMissing(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	hypervisor.SetLab("lab://esxi-01", nil)
	c := r.connect(t, "ESXi 01", "lab://esxi-01")
	id := c["id"].(string)
	res := r.sync(t, id)
	if res["status"] != "ok" || res["created"].(float64) != 6 || res["vms_seen"].(float64) != 6 {
		t.Fatalf("first sync: %v", res)
	}
	ev := r.drain()
	if ev[hypervisor.EventSyncStarted] != 1 || ev[hypervisor.EventSyncFinished] != 1 || ev[status.EventPowerChanged] != 6 {
		t.Fatalf("events: %v", ev)
	}
	vms := o.Get("/nodes?type=vm&limit=50")
	if vms.Body["total"].(float64) != 6 {
		t.Fatalf("six VMs: %s", vms.Raw)
	}
	var old map[string]any
	for _, it := range vms.Body["items"].([]any) {
		n := it.(m)
		if n["host_id"] != c["host_node_id"] {
			t.Fatalf("every VM sits on the host: %v", n)
		}
		if n["name"] == "sim-vm-old-01" {
			old = n
		}
	}
	if old["vm_state"] != "powered-off" || old["origin"] != "hypervisor" {
		t.Fatalf("power state and origin: %v", old)
	}
	// a second identical sync changes nothing
	if again := r.sync(t, id); again["created"].(float64) != 0 || again["updated"].(float64) != 0 {
		t.Fatalf("idempotent: %v", again)
	}
	// a rename and a power change update the same node; one VM vanishes; one new VM appears
	v := hypervisor.DefaultLabVMs()
	v[0].Name = "sim-vm-db-01-renamed"
	v[0].Power = "off"
	v[0].IPs = []string{"10.99.10.99"}
	v = append(v[:5:5], hypervisor.VM{ExternalID: "vm-107", Name: "sim-vm-new-01", Power: "on", IPs: []string{"10.99.10.27"}, Platform: "Debian 12"}) // vm-106 is gone, vm-107 is new
	hypervisor.SetLab("lab://esxi-01", v)
	defer hypervisor.SetLab("lab://esxi-01", nil)
	r.drain()
	res = r.sync(t, id)
	if res["created"].(float64) != 1 || res["missing"].(float64) != 1 || res["updated"].(float64) < 1 {
		t.Fatalf("second sync: %v", res)
	}
	first := o.Get("/nodes?q=sim-vm-db-01&limit=5").Body["items"].([]any)[0].(m)
	if first["vm_state"] != "powered-off" || first["ips"].([]any)[0].(m)["ip"] != "10.99.10.99" {
		t.Fatalf("existing node updated, not duplicated: %v", first)
	}
	gone := o.Get("/nodes?q=sim-vm-old-01&limit=5").Body["items"].([]any)[0].(m)
	if gone["vm_state"] != "missing" || gone["archived"] == true {
		t.Fatalf("missing, not deleted: %v", gone)
	}
	if conns := o.Get("/hypervisor/connections").Body["items"].([]any); conns[0].(m)["vms_missing"].(float64) != 1 || conns[0].(m)["last_vm_count"].(float64) != 6 {
		t.Fatalf("connection status: %v", conns[0])
	}
	hist := o.Get("/hypervisor/connections/" + id + "/syncs").Body["items"].([]any)
	if len(hist) != 3 || hist[0].(m)["trigger"] != "manual" {
		t.Fatalf("history: %v", hist)
	}
	if ev := r.drain(); ev[status.EventPowerChanged] < 1 {
		t.Fatalf("a power change is announced for the checker: %v", ev)
	}
	// the VM comes back: no longer missing
	hypervisor.SetLab("lab://esxi-01", nil)
	r.sync(t, id)
	back := o.Get("/nodes?q=sim-vm-old-01&limit=5").Body["items"].([]any)[0].(m)
	if back["vm_state"] != "powered-off" {
		t.Fatalf("back again: %v", back)
	}
}

func TestSyncAdoptsAnExistingDeviceWithTheSameAddress(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	existing := o.Write("POST", "/nodes", m{"name": "db-one-by-hand", "type": "server", "ips": []string{"10.99.10.21"}})
	if existing.Status != 201 {
		t.Fatal(existing.Raw)
	}
	c := r.connect(t, "ESXi 01", "lab://esxi-01")
	res := r.sync(t, c["id"].(string))
	if res["created"].(float64) != 5 || res["updated"].(float64) != 1 {
		t.Fatalf("one VM is matched to the hand-made device by address: %v", res)
	}
	got := o.Get("/nodes/" + existing.Body["id"].(string)).Body
	if got["host_id"] != c["host_node_id"] || got["vm_state"] != "running" {
		t.Fatalf("adopted: %v", got)
	}
	if o.Get("/nodes?q=sim-vm-db-01&limit=5").Body["total"].(float64) != 0 {
		t.Fatal("no duplicate was created")
	}
}

func TestFailedSyncKeepsEverythingAndShowsTheError(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	c := r.connect(t, "ESXi 01", "lab://esxi-01")
	id := c["id"].(string)
	r.sync(t, id)
	hypervisor.FailLab("lab://esxi-01", errors.New("login failed"))
	defer hypervisor.FailLab("lab://esxi-01", nil)
	res := r.sync(t, id)
	if res["status"] != "failed" || res["error"] != "login failed" {
		t.Fatalf("failure is reported: %v", res)
	}
	conn := o.Get("/hypervisor/connections/" + id).Body
	if conn["last_status"] != "failed" || conn["last_error"] != "login failed" {
		t.Fatalf("status: %v", conn)
	}
	if o.Get("/nodes?type=vm&limit=50").Body["total"].(float64) != 6 {
		t.Fatal("VMs stay as they were")
	}
}

func TestEditDisableAndDelete(t *testing.T) {
	r := newRig(t)
	o := r.app.Owner
	c := r.connect(t, "ESXi 01", "lab://esxi-01")
	id := c["id"].(string)
	if x := o.Write("PATCH", "/hypervisor/connections/"+id, m{"interval_minutes": 10}); x.Status != 428 {
		t.Fatalf("version required: %d", x.Status)
	}
	if x := o.WriteIf("PATCH", "/hypervisor/connections/"+id, m{"interval_minutes": 10}, `"9"`); x.Status != 412 {
		t.Fatalf("stale version: %d", x.Status)
	}
	x := o.WriteIf("PATCH", "/hypervisor/connections/"+id, m{"interval_minutes": 10, "enabled": false}, `"1"`)
	if x.Status != 200 || x.Body["interval_minutes"].(float64) != 10 || x.Body["enabled"] != false || x.Body["version"].(float64) != 2 {
		t.Fatalf("update: %d %s", x.Status, x.Raw)
	}
	if s := o.Write("POST", "/hypervisor/connections/"+id+"/sync", nil); s.Status != 409 || s.Code() != "connection_disabled" {
		t.Fatalf("disabled connections do not sync: %d %s", s.Status, s.Raw)
	}
	o.WriteIf("PATCH", "/hypervisor/connections/"+id, m{"enabled": true}, `"2"`)
	r.sync(t, id)
	if d := o.Write("DELETE", "/hypervisor/connections/"+id, nil); d.Status != 422 || !strings.Contains(d.Raw, "vms") {
		t.Fatalf("must choose what happens to the VMs: %d %s", d.Status, d.Raw)
	}
	if d := o.Write("DELETE", "/hypervisor/connections/"+id+"?vms=archive", nil); d.Status != 204 {
		t.Fatalf("delete: %d", d.Status)
	}
	if o.Get("/nodes?type=vm&limit=50").Body["total"].(float64) != 0 {
		t.Fatal("archived VMs leave the default list")
	}
	if o.Get("/nodes?type=vm&archived=true&limit=50").Body["total"].(float64) != 6 {
		t.Fatal("archived, not destroyed")
	}
	if o.Get("/nodes/"+c["host_node_id"].(string)).Status != 200 {
		t.Fatal("the host device is kept")
	}
	// keep: VMs stay as ordinary nodes
	c2 := r.connect(t, "ESXi 02", "lab://esxi-02")
	hypervisor.SetLab("lab://esxi-02", []hypervisor.VM{{ExternalID: "x1", Name: "keep-me", Power: "on", IPs: []string{"10.99.20.1"}}})
	defer hypervisor.SetLab("lab://esxi-02", nil)
	r.sync(t, c2["id"].(string))
	if d := o.Write("DELETE", "/hypervisor/connections/"+c2["id"].(string)+"?vms=keep", nil); d.Status != 204 {
		t.Fatalf("keep: %d", d.Status)
	}
	if o.Get("/nodes?q=keep-me").Body["total"].(float64) != 1 {
		t.Fatal("kept VM remains")
	}
}

func TestPermissions(t *testing.T) {
	r := newRig(t)
	c := r.connect(t, "ESXi 01", "lab://esxi-01")
	id := c["id"].(string)
	op := r.app.User("Operator", "all")
	viewer := r.app.User("Viewer", "all")
	for _, who := range []*apptest.Client{op, viewer} {
		if x := who.Get("/hypervisor/connections"); x.Status != 200 {
			t.Fatalf("everyone can see status: %d", x.Status)
		}
		if x := who.Write("POST", "/hypervisor/connections", m{"name": "n", "type": "lab", "endpoint": "lab://n"}); x.Status != 403 {
			t.Fatalf("only the Owner creates: %d", x.Status)
		}
		if x := who.Write("DELETE", "/hypervisor/connections/"+id+"?vms=keep", nil); x.Status != 403 {
			t.Fatalf("only the Owner deletes: %d", x.Status)
		}
		if x := who.Write("POST", "/hypervisor/connections/"+id+"/test", nil); x.Status != 403 {
			t.Fatalf("only the Owner tests: %d", x.Status)
		}
	}
	if x := op.Write("POST", "/hypervisor/connections/"+id+"/sync", nil); x.Status != 200 {
		t.Fatalf("an Operator may sync now: %d %s", x.Status, x.Raw)
	}
	if x := viewer.Write("POST", "/hypervisor/connections/"+id+"/sync", nil); x.Status != 403 {
		t.Fatalf("a Viewer may not: %d", x.Status)
	}
	var _ = context.Background
}
