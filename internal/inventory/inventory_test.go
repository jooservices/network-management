package inventory_test

import (
	"strconv"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apptest"
)

type node = map[string]any

func create(t *testing.T, c *apptest.Client, body node) apptest.Resp {
	t.Helper()
	return c.Write("POST", "/nodes", body)
}

func mustCreate(t *testing.T, c *apptest.Client, body node) node {
	t.Helper()
	r := create(t, c, body)
	if r.Status != 201 {
		t.Fatalf("create %v: %d %s", body["name"], r.Status, r.Raw)
	}
	return r.Body
}

func setup(t *testing.T) *apptest.App {
	t.Helper()
	return apptest.New(t, func(api chi.Router, a *apptest.App) { inventory.New(a.Pool, nil).Routes(api) })
}

func TestNodeLifecycleAndConcurrency(t *testing.T) {
	app := setup(t)
	o := app.Owner
	if r := create(t, o, node{}); r.Status != 422 || !strings.Contains(r.Raw, "name") || !strings.Contains(r.Raw, "type") {
		t.Fatalf("name and type are required: %d %s", r.Status, r.Raw)
	}
	for field, body := range map[string]node{
		"type":          {"name": "x", "type": "toaster"},
		"zone":          {"name": "x", "type": "switch", "zone": "Nowhere"},
		"ips[1]":        {"name": "x", "type": "switch", "ips": []string{"10.0.0.1", "300.1.1.1"}},
		"interfaces[0]": {"name": "x", "type": "switch", "interfaces": []node{{"name": "p1", "mac": "zz:zz"}}},
		"custom.poe":    {"name": "x", "type": "switch", "custom": node{"poe_budget_w": "lots"}},
	} {
		if r := create(t, o, body); r.Status != 422 {
			t.Errorf("%s must be refused: %d %s", field, r.Status, r.Raw)
		}
	}
	n := mustCreate(t, o, node{"name": "  sim-cnmatrix-ex2028p ", "type": "switch", "vendor": "Cambium", "series": "cnMatrix", "model": "EX2028-P", "serial": "CB2028-4412",
		"ips": []string{"10.99.1.2"}, "tags": []string{"Core", "poe", "core", " "}, "interfaces": []node{{"name": "port1", "mac": "AA:BB:CC:00:11:22", "speed": "10G", "up": true}},
		"services": []node{{"port": 22, "proto": "tcp", "name": "ssh"}}, "custom": node{"poe_budget_w": 370}})
	id := n["id"].(string)
	if n["name"] != "sim-cnmatrix-ex2028p" || n["zone"] != "Unassigned" || n["version"].(float64) != 1 || n["origin"] != "manual" {
		t.Fatalf("defaults and trimming: %v", n)
	}
	if tags := n["tags"].([]any); len(tags) != 2 || tags[0] != "core" {
		t.Fatalf("tags are lower-cased, de-duplicated and sorted: %v", tags)
	}
	if ifs := n["interfaces"].([]any); ifs[0].(node)["mac"] != "aa:bb:cc:00:11:22" {
		t.Fatalf("mac normalised: %v", ifs)
	}
	if prov := n["provenance"].(node); prov["serial"].(node)["source"] != "manual" {
		t.Fatalf("provenance: %v", prov)
	}
	if r := create(t, o, node{"name": "SIM-CNMATRIX-EX2028P", "type": "switch"}); r.Status != 409 || r.Code() != "node_name_taken" || !strings.Contains(r.Raw, "zone Unassigned") {
		t.Fatalf("case-insensitive duplicate name in a zone: %d %s", r.Status, r.Raw)
	}
	if r := create(t, o, node{"name": "other", "type": "switch", "vendor": "cambium", "serial": "CB2028-4412"}); r.Status != 409 || r.Code() != "serial_taken" {
		t.Fatalf("serial unique per vendor: %d %s", r.Status, r.Raw)
	}
	app.Owner.Write("POST", "/zones", node{"name": "Lab LAN"})
	mustCreate(t, o, node{"name": "sim-cnmatrix-ex2028p", "type": "switch", "zone": "Lab LAN"}) // same name, other zone: fine

	got := o.Get("/nodes/" + id)
	if got.Status != 200 || got.Header.Get("ETag") != `"1"` {
		t.Fatalf("get with ETag: %d %v", got.Status, got.Header)
	}
	if r := o.Write("PATCH", "/nodes/"+id, node{"notes": "x"}); r.Status != 428 || r.Code() != "precondition_required" {
		t.Fatalf("PATCH needs If-Match: %d %s", r.Status, r.Raw)
	}
	if r := o.WriteIf("PATCH", "/nodes/"+id, node{"notes": "x"}, `"7"`); r.Status != 412 || r.Code() != "version_conflict" {
		t.Fatalf("stale version: %d %s", r.Status, r.Raw)
	}
	up := o.WriteIf("PATCH", "/nodes/"+id, node{"notes": "breaker 3", "zone": "Lab LAN", "ips": []string{"10.99.1.2", "10.99.10.1"}}, `"1"`)
	if up.Status == 200 {
		t.Fatalf("moving into a zone that already has this name must conflict: %s", up.Raw)
	}
	up = o.WriteIf("PATCH", "/nodes/"+id, node{"notes": "breaker 3", "ips": []string{"10.99.1.2", "10.99.10.1"}, "firmware": "1.4.2"}, `"1"`)
	if up.Status != 200 || up.Header.Get("ETag") != `"2"` || up.Body["notes"] != "breaker 3" || up.Body["model"] != "EX2028-P" || len(up.Body["ips"].([]any)) != 2 {
		t.Fatalf("partial update keeps the rest: %d %s", up.Status, up.Raw)
	}
	if r := o.WriteIf("PATCH", "/nodes/"+id, node{"notes": "again"}, `"1"`); r.Status != 412 {
		t.Fatalf("the old version must now be refused: %d", r.Status)
	}
	// archive, restore, delete
	if r := o.Write("DELETE", "/nodes/"+id+"?confirm_name=sim-cnmatrix-ex2028p", nil); r.Status != 409 || r.Code() != "not_archived" {
		t.Fatalf("delete needs archive first: %d %s", r.Status, r.Raw)
	}
	ar := o.WriteIf("POST", "/nodes/"+id+"/archive", nil, `"2"`)
	if ar.Status != 200 || ar.Body["archived"] != true {
		t.Fatalf("archive: %d %s", ar.Status, ar.Raw)
	}
	if l := o.Get("/nodes?q=cnmatrix"); l.Body["total"].(float64) != 1 {
		t.Fatalf("archived nodes leave the list (the other zone's copy remains): %s", l.Raw)
	}
	if l := o.Get("/nodes?archived=true"); l.Body["total"].(float64) != 1 {
		t.Fatalf("archived list: %s", l.Raw)
	}
	if r := o.WriteIf("PATCH", "/nodes/"+id, node{"notes": "x"}, `"3"`); r.Status != 409 || r.Code() != "node_archived" {
		t.Fatalf("archived nodes cannot be edited: %d %s", r.Status, r.Raw)
	}
	if r := o.Write("DELETE", "/nodes/"+id+"?confirm_name=wrong", nil); r.Status != 422 || r.Code() != "confirm_mismatch" {
		t.Fatalf("typed confirmation: %d %s", r.Status, r.Raw)
	}
	if r := o.WriteIf("POST", "/nodes/"+id+"/restore", nil, `"3"`); r.Status != 200 || r.Body["archived"] != false {
		t.Fatalf("restore: %d %s", r.Status, r.Raw)
	}
	o.WriteIf("POST", "/nodes/"+id+"/archive", nil, `"4"`)
	op := app.User("Operator", "all")
	if r := op.Write("DELETE", "/nodes/"+id+"?confirm_name=sim-cnmatrix-ex2028p", nil); r.Status != 403 {
		t.Fatalf("only an Owner deletes for good: %d", r.Status)
	}
	if r := o.Write("DELETE", "/nodes/"+id+"?confirm_name=sim-cnmatrix-ex2028p", nil); r.Status != 204 {
		t.Fatalf("delete: %d %s", r.Status, r.Raw)
	}
	if r := o.Get("/nodes/" + id); r.Status != 404 {
		t.Fatalf("gone: %d", r.Status)
	}
	// every change is in the audit log
	entries, _, _ := audit.List(t.Context(), app.Pool, audit.Filter{ActionLike: "node."})
	seen := map[string]bool{}
	for _, e := range entries {
		seen[e.Action] = true
	}
	for _, a := range []string{"node.created", "node.updated", "node.archived", "node.restored", "node.deleted"} {
		if !seen[a] {
			t.Errorf("audit is missing %s", a)
		}
	}
}

func TestListFiltersSortAndPaging(t *testing.T) {
	app := setup(t)
	o := app.Owner
	o.Write("POST", "/zones", node{"name": "Servers"})
	for i, nm := range []string{"sim-ds925", "sim-esxi-01", "sim-esxi-02", "sim-ups", "sim-vm-db-01"} {
		typ := map[int]string{0: "nas", 1: "hypervisor", 2: "hypervisor", 3: "ups", 4: "vm"}[i]
		zone := "Unassigned"
		if i >= 1 && i != 3 {
			zone = "Servers"
		}
		mustCreate(t, o, node{"name": nm, "type": typ, "zone": zone, "ips": []string{"10.99.1." + strconv.Itoa(10-i)}, "tags": []string{"lab"}, "vendor": "V" + strconv.Itoa(i)})
	}
	count := func(q string) int { return int(o.Get("/nodes" + q).Body["total"].(float64)) }
	for q, want := range map[string]int{"": 5, "?q=esxi": 2, "?q=10.99.1.7": 1, "?zone=servers": 3, "?type=hypervisor": 2, "?tag=LAB": 5, "?status=unknown": 5, "?status=online": 0, "?q=zzz": 0, "?q=%25": 0} {
		if got := count(q); got != want {
			t.Errorf("%q: want %d got %d", q, want, got)
		}
	}
	names := func(q string) []string {
		var out []string
		for _, it := range o.Get("/nodes" + q).Body["items"].([]any) {
			out = append(out, it.(node)["name"].(string))
		}
		return out
	}
	if n := names("?sort=name&dir=desc"); n[0] != "sim-vm-db-01" || n[4] != "sim-ds925" {
		t.Fatalf("sort name desc: %v", n)
	}
	if n := names("?sort=ip"); n[0] != "sim-vm-db-01" {
		t.Fatalf("sort by address: %v", n)
	}
	p1 := o.Get("/nodes?limit=2&sort=name")
	if len(p1.Body["items"].([]any)) != 2 || p1.Body["next_cursor"] != "2" || p1.Body["total"].(float64) != 5 {
		t.Fatalf("page 1: %s", p1.Raw)
	}
	p3 := o.Get("/nodes?limit=2&sort=name&cursor=4")
	if len(p3.Body["items"].([]any)) != 1 || p3.Body["next_cursor"] != "" {
		t.Fatalf("last page: %s", p3.Raw)
	}
	sum := o.Get("/summary")
	if sum.Body["total"].(float64) != 5 || sum.Body["by_zone"].(node)["Servers"].(float64) != 3 {
		t.Fatalf("summary: %s", sum.Raw)
	}
}

func TestRolesAndZoneScope(t *testing.T) {
	app := setup(t)
	o := app.Owner
	o.Write("POST", "/zones", node{"name": "Servers"})
	o.Write("POST", "/zones", node{"name": "Remote"})
	srv := mustCreate(t, o, node{"name": "sim-esxi-01", "type": "hypervisor", "zone": "Servers"})
	rem := mustCreate(t, o, node{"name": "sim-rpi-jump-01", "type": "server", "zone": "Remote"})
	viewer := app.User("Viewer", "all")
	if r := viewer.Get("/nodes"); r.Status != 200 || r.Body["total"].(float64) != 2 {
		t.Fatalf("viewer reads: %d %s", r.Status, r.Raw)
	}
	if r := create(t, viewer, node{"name": "x", "type": "other"}); r.Status != 403 {
		t.Fatalf("viewer cannot write: %d", r.Status)
	}
	if r := viewer.Get("/nodes/export"); r.Status != 200 || !strings.Contains(r.Raw, "sim-esxi-01") {
		t.Fatalf("viewer may export: %d", r.Status)
	}
	if r := viewer.Write("POST", "/nodes/import", node{"format": "csv", "data": "name\nx"}); r.Status != 403 {
		t.Fatalf("viewer may not import: %d", r.Status)
	}
	scoped := app.User("Operator", "zone:Servers")
	if l := scoped.Get("/nodes"); l.Body["total"].(float64) != 1 {
		t.Fatalf("a zone-scoped person sees only their zone: %s", l.Raw)
	}
	if r := scoped.Get("/nodes/" + rem["id"].(string)); r.Status != 404 {
		t.Fatalf("another zone's node is invisible, not forbidden: %d", r.Status)
	}
	if r := create(t, scoped, node{"name": "sim-vm-01", "type": "vm", "zone": "Servers"}); r.Status != 201 {
		t.Fatalf("write in own zone: %d %s", r.Status, r.Raw)
	}
	if r := create(t, scoped, node{"name": "sim-vm-02", "type": "vm", "zone": "Remote"}); r.Status != 403 {
		t.Fatalf("write in another zone: %d", r.Status)
	}
	if r := scoped.WriteIf("PATCH", "/nodes/"+srv["id"].(string), node{"zone": "Remote"}, `"1"`); r.Status != 403 {
		t.Fatalf("moving a node out of the zone: %d", r.Status)
	}
	if r := scoped.Write("POST", "/zones", node{"name": "Mine"}); r.Status != 403 {
		t.Fatalf("zone management needs the whole network: %d", r.Status)
	}
	if r := scoped.Get("/summary"); r.Body["total"].(float64) != 2 {
		t.Fatalf("summary counts only the visible zone (1 existing + 1 created): %s", r.Raw)
	}
}

func TestLinks(t *testing.T) {
	app := setup(t)
	o := app.Owner
	a := mustCreate(t, o, node{"name": "sw", "type": "switch"})["id"].(string)
	b := mustCreate(t, o, node{"name": "nas", "type": "nas"})["id"].(string)
	if r := o.Write("POST", "/links", node{"a": a, "b": a}); r.Status != 422 || r.Code() != "link_self" {
		t.Fatalf("self link: %d %s", r.Status, r.Raw)
	}
	if r := o.Write("POST", "/links", node{"a": a, "b": "00000000-0000-0000-0000-000000000000"}); r.Status != 422 {
		t.Fatalf("unknown end: %d", r.Status)
	}
	l := o.Write("POST", "/links", node{"a": a, "b": b, "a_port": "port3", "b_port": "eth0", "speed": "1G"})
	if l.Status != 201 || l.Body["kind"] != "manual" || l.Body["confirmed"] != true {
		t.Fatalf("create: %d %s", l.Status, l.Raw)
	}
	if r := o.Write("POST", "/links", node{"a": b, "b": a, "a_port": "eth0", "b_port": "port3"}); r.Status != 409 || r.Code() != "link_exists" {
		t.Fatalf("the same pair of ports in the other direction is a duplicate: %d %s", r.Status, r.Raw)
	}
	id := l.Body["id"].(string)
	if r := o.Write("PATCH", "/links/"+id, node{"locked": true}); r.Status != 200 || r.Body["locked"] != true {
		t.Fatalf("lock: %d", r.Status)
	}
	if r := o.Write("PATCH", "/links/"+id, node{"hidden": true}); r.Status != 409 || r.Code() != "link_locked" {
		t.Fatalf("a locked link cannot be hidden: %d %s", r.Status, r.Raw)
	}
	if r := o.Write("PATCH", "/links/"+id, node{"locked": false, "hidden": true}); r.Status != 200 {
		t.Fatalf("unlock and hide together: %d %s", r.Status, r.Raw)
	}
	if lst := o.Get("/links"); len(lst.Body["items"].([]any)) != 0 {
		t.Fatalf("hidden links are not listed: %s", lst.Raw)
	}
	if lst := o.Get("/links?hidden=true"); len(lst.Body["items"].([]any)) != 1 {
		t.Fatalf("hidden links on request: %s", lst.Raw)
	}
	if r := app.User("Viewer", "all").Write("POST", "/links", node{"a": a, "b": b}); r.Status != 403 {
		t.Fatalf("viewer: %d", r.Status)
	}
}

func TestZonesLocationsSubnetsAndTypes(t *testing.T) {
	app := setup(t)
	o := app.Owner
	if r := o.Write("POST", "/zones", node{"name": ""}); r.Status != 422 {
		t.Fatalf("empty zone name: %d", r.Status)
	}
	if r := o.Write("POST", "/zones", node{"name": "Lab", "color": "blue"}); r.Status != 422 || r.Code() != "color_invalid" {
		t.Fatalf("colour: %d %s", r.Status, r.Raw)
	}
	z := o.Write("POST", "/zones", node{"name": "Lab LAN", "color": "#1d5fd6"})
	if z.Status != 201 {
		t.Fatal(z.Raw)
	}
	if r := o.Write("POST", "/zones", node{"name": "lab lan"}); r.Status != 409 || r.Code() != "zone_name_taken" {
		t.Fatalf("duplicate zone: %d %s", r.Status, r.Raw)
	}
	mustCreate(t, o, node{"name": "n1", "type": "switch", "zone": "Lab LAN"})
	if r := o.Write("DELETE", "/zones/"+z.Body["id"].(string), nil); r.Status != 409 || !strings.Contains(r.Raw, "1 devices still use this zone. Move them first.") {
		t.Fatalf("zone in use: %d %s", r.Status, r.Raw)
	}
	var unassigned string
	for _, it := range o.Get("/zones").Body["items"].([]any) {
		if it.(node)["name"] == "Unassigned" {
			unassigned = it.(node)["id"].(string)
		}
	}
	if r := o.Write("DELETE", "/zones/"+unassigned, nil); r.Status != 409 || r.Code() != "zone_protected" {
		t.Fatalf("built-in zone: %d", r.Status)
	}
	// locations
	if r := o.Write("POST", "/locations", node{"kind": "room", "name": "Server room"}); r.Status != 422 {
		t.Fatalf("a room needs a site: %d", r.Status)
	}
	site := o.Write("POST", "/locations", node{"kind": "site", "name": "Home lab"}).Body["id"].(string)
	room := o.Write("POST", "/locations", node{"kind": "room", "name": "Server room", "parent_id": site})
	if room.Status != 201 {
		t.Fatal(room.Raw)
	}
	if r := o.Write("POST", "/locations", node{"kind": "rack", "name": "Rack A", "parent_id": site}); r.Status != 422 {
		t.Fatalf("a rack goes in a room: %d", r.Status)
	}
	if r := o.Write("DELETE", "/locations/"+site, nil); r.Status != 409 || r.Code() != "location_in_use" {
		t.Fatalf("site with a room: %d %s", r.Status, r.Raw)
	}
	// subnets
	for body, code := range map[string]string{`{"cidr":"banana"}`: "cidr_invalid", `{"cidr":"10.99.1.5/24"}`: "cidr_invalid", `{"cidr":"10.99.1.0/24","vlan_id":5000}`: "vlan_invalid", `{"cidr":"10.99.1.0/24","gateway":"10.1.1.1"}`: "gateway_outside"} {
		if r := o.Write("POST", "/subnets", []byte(body)); r.Status != 422 || r.Code() != code {
			t.Errorf("%s: want %s got %d %s", body, code, r.Status, r.Raw)
		}
	}
	if r := o.Write("POST", "/subnets", []byte(`{"cidr":"10.99.1.0/24","vlan_id":10,"vlan_name":"Infrastructure","gateway":"10.99.1.1"}`)); r.Status != 201 {
		t.Fatalf("subnet: %d %s", r.Status, r.Raw)
	}
	if r := o.Write("POST", "/subnets", []byte(`{"cidr":"10.99.0.0/16"}`)); r.Status != 409 || r.Code() != "subnet_overlap" {
		t.Fatalf("overlap: %d %s", r.Status, r.Raw)
	}
	mustCreate(t, o, node{"name": "n2", "type": "switch", "ips": []string{"10.99.1.20"}})
	subs := o.Get("/subnets").Body["items"].([]any)
	if subs[0].(node)["node_count"].(float64) != 1 {
		t.Fatalf("subnet counts devices by address: %v", subs)
	}
	// custom types with fields
	if r := o.Write("POST", "/node-types", node{"id": "Bad Id", "label": "x"}); r.Status != 422 {
		t.Fatalf("type id: %d", r.Status)
	}
	if r := o.Write("POST", "/node-types", node{"id": "rack_pdu", "label": "Rack PDU", "fields": []node{{"key": "outlets", "label": "Outlets", "type": "number", "required": true}, {"key": "outlets", "label": "Dup", "type": "number"}}}); r.Status != 422 {
		t.Fatalf("duplicate key: %d", r.Status)
	}
	if r := o.Write("POST", "/node-types", node{"id": "rack_pdu", "label": "Rack PDU", "fields": []node{{"key": "outlets", "label": "Outlets", "type": "number", "required": true}}}); r.Status != 201 {
		t.Fatalf("type: %d %s", r.Status, r.Raw)
	}
	if r := create(t, o, node{"name": "pdu-1", "type": "rack_pdu"}); r.Status != 201 {
		// required custom fields are only enforced when custom values are sent; a bare create is allowed
		t.Fatalf("pdu: %d %s", r.Status, r.Raw)
	}
	if r := create(t, o, node{"name": "pdu-2", "type": "rack_pdu", "custom": node{"outlets": "eight"}}); r.Status != 422 {
		t.Fatalf("custom field type: %d", r.Status)
	}
	if r := o.Write("DELETE", "/node-types/switch", nil); r.Status != 409 || r.Code() != "type_builtin" {
		t.Fatalf("builtin type: %d", r.Status)
	}
	if r := o.Write("DELETE", "/node-types/rack_pdu", nil); r.Status != 409 || r.Code() != "type_in_use" {
		t.Fatalf("type in use: %d", r.Status)
	}
	if r := app.User("Operator", "all").Write("POST", "/zones", node{"name": "Op zone"}); r.Status != 201 {
		t.Fatalf("an Operator with the whole network may create zones: %d", r.Status)
	}
}

func TestSavedViewsBelongToOnePerson(t *testing.T) {
	app := setup(t)
	a, b := app.Owner, app.User("Operator", "all")
	v := a.Write("POST", "/views", node{"name": "Problems", "filters": node{"status": "degraded"}})
	if v.Status != 201 {
		t.Fatal(v.Raw)
	}
	if r := a.Write("POST", "/views", node{"name": "Problems"}); r.Status != 409 || r.Code() != "view_name_taken" {
		t.Fatalf("duplicate: %d", r.Status)
	}
	if r := a.Write("POST", "/views", node{"name": ""}); r.Status != 422 {
		t.Fatalf("empty name: %d", r.Status)
	}
	if l := b.Get("/views"); len(l.Body["items"].([]any)) != 0 {
		t.Fatalf("someone else's views are private: %s", l.Raw)
	}
	if r := b.Write("DELETE", "/views/"+v.Body["id"].(string), nil); r.Status != 404 {
		t.Fatalf("deleting another person's view: %d", r.Status)
	}
	if r := a.Write("DELETE", "/views/"+v.Body["id"].(string), nil); r.Status != 204 {
		t.Fatalf("delete own: %d", r.Status)
	}
}

func TestImportAndExport(t *testing.T) {
	app := setup(t)
	o := app.Owner
	mustCreate(t, o, node{"name": "sim-printer", "type": "printer"})
	csv := "name,type,vendor,series,model,ip,mac,zone,tags\nsw-office-02,switch,Cambium,cnMatrix,EX2028-P,10.99.1.40,02:99:aa:bb:cc:01,Lab LAN,poe;office\nap-lobby,ap,Ubiquiti,UniFi,U6 Pro,10.99.1.41,02:99:aa:bb:cc:02,Lab LAN,wifi\nsim-printer,printer,HP,LaserJet,M404dn,10.99.2.30,,,\nbroken-row,toaster,,,,10.99.999.1,zz:zz,,"
	chk := o.Write("POST", "/nodes/import", node{"format": "csv", "data": csv})
	if chk.Status != 200 || chk.Body["valid"].(float64) != 2 || chk.Body["skipped"].(float64) != 1 || chk.Body["invalid"].(float64) != 1 || chk.Body["created"].(float64) != 0 {
		t.Fatalf("check counts: %s", chk.Raw)
	}
	if !strings.Contains(chk.Raw, "will be created") || !strings.Contains(chk.Raw, "already exists") || !strings.Contains(chk.Raw, "type_unknown") && !strings.Contains(chk.Raw, "device type") {
		t.Fatalf("rows explain themselves: %s", chk.Raw)
	}
	if o.Get("/nodes").Body["total"].(float64) != 1 {
		t.Fatal("checking must not write")
	}
	ap := o.Write("POST", "/nodes/import", node{"format": "csv", "data": csv, "apply": true})
	if ap.Status != 200 || ap.Body["created"].(float64) != 2 {
		t.Fatalf("apply: %s", ap.Raw)
	}
	if o.Get("/nodes").Body["total"].(float64) != 3 || o.Get("/nodes?zone=Lab+LAN").Body["total"].(float64) != 2 {
		t.Fatalf("imported nodes land in the new zone")
	}
	if r := o.Write("POST", "/nodes/import", node{"format": "csv", "data": "type\nswitch"}); r.Status != 422 || r.Code() != "csv_header" {
		t.Fatalf("header: %d %s", r.Status, r.Raw)
	}
	if r := o.Write("POST", "/nodes/import", node{"format": "json", "data": "{nope"}); r.Status != 422 || r.Code() != "json_invalid" {
		t.Fatalf("bad json: %d %s", r.Status, r.Raw)
	}
	if r := o.Write("POST", "/nodes/import", node{"format": "csv", "data": " "}); r.Status != 422 {
		t.Fatalf("empty: %d", r.Status)
	}
	js := o.Write("POST", "/nodes/import", node{"format": "json", "data": `[{"name":"from-json","type":"server","ips":["10.1.1.1"],"tags":["a","b"]}]`, "apply": true})
	if js.Status != 200 || js.Body["created"].(float64) != 1 {
		t.Fatalf("json import: %s", js.Raw)
	}
	ex := o.Get("/nodes/export")
	if ex.Status != 200 || !strings.HasPrefix(ex.Raw, "name,type,vendor,series,model,ip,mac,zone,tags") || !strings.Contains(ex.Raw, "sw-office-02,switch,Cambium,cnMatrix,EX2028-P,10.99.1.40,02:99:aa:bb:cc:01,Lab LAN,office;poe") {
		t.Fatalf("csv export: %d %s", ex.Status, ex.Raw)
	}
	if !strings.Contains(ex.Header.Get("Content-Disposition"), "attachment") {
		t.Fatal("export is a download")
	}
	if j := o.Get("/nodes/export?format=json"); !strings.Contains(j.Raw, `"nodes"`) || !strings.Contains(j.Raw, "from-json") {
		t.Fatalf("json export: %s", j.Raw)
	}
}

func TestDefaultViewExportFiltersAndDeletePreview(t *testing.T) {
	app := setup(t)
	o := app.Owner
	a := mustCreate(t, o, node{"name": "keep-me", "type": "switch", "tags": []string{"core"}})
	b := mustCreate(t, o, node{"name": "other-box", "type": "server", "interfaces": []node{{"name": "e0"}}, "services": []node{{"port": 22, "proto": "tcp", "name": "ssh"}}})

	v1 := o.Write("POST", "/views", node{"name": "Cores", "filters": node{"tag": "core"}, "is_default": true})
	v2 := o.Write("POST", "/views", node{"name": "Servers", "filters": node{"type": "server"}})
	if v1.Status != 201 || v1.Body["is_default"] != true || v2.Body["is_default"] != false {
		t.Fatalf("create views: %s %s", v1.Raw, v2.Raw)
	}
	if r := o.Write("POST", "/views/"+v2.Body["id"].(string)+"/default", nil); r.Status != 204 {
		t.Fatalf("set default: %d %s", r.Status, r.Raw)
	}
	for _, it := range o.Get("/views").Body["items"].([]any) {
		v := it.(node)
		if want := v["name"] == "Servers"; v["is_default"] != want || v["filters"].(node)["_default"] != nil {
			t.Errorf("exactly one default, and the marker stays internal: %v", v)
		}
	}
	if r := o.Write("POST", "/views/00000000-0000-0000-0000-000000000000/default", nil); r.Status != 404 {
		t.Errorf("unknown view: %d", r.Status)
	}

	if r := o.Get("/nodes/export.csv?tag=core"); r.Status != 200 || !strings.Contains(r.Raw, "keep-me") || strings.Contains(r.Raw, "other-box") {
		t.Errorf("the export follows the list filters: %d %s", r.Status, r.Raw)
	}

	if r := o.Get("/nodes/" + b["id"].(string) + "/delete-preview"); r.Status != 200 || r.Body["interfaces"].(float64) != 1 || r.Body["services"].(float64) != 1 || r.Body["history"].(float64) < 1 {
		t.Errorf("delete preview counts: %d %s", r.Status, r.Raw)
	}
	if r := o.Get("/nodes/00000000-0000-0000-0000-000000000000/delete-preview"); r.Status != 404 {
		t.Errorf("unknown node: %d", r.Status)
	}
	_ = a
}

func TestArchivedNodeShowsWhenAndBy(t *testing.T) {
	app := setup(t)
	o := app.Owner
	n := mustCreate(t, o, node{"name": "old-box", "type": "server"})
	if n["archived_at"] != nil || n["archived_by"] != "" {
		t.Fatalf("an active node has no archive stamp: %v", n)
	}
	r := o.WriteIf("POST", "/nodes/"+n["id"].(string)+"/archive", nil, `"1"`)
	if r.Status != 200 || r.Body["archived_at"] == nil || r.Body["archived_by"] == "" {
		t.Fatalf("archived node reports when and by whom: %d %s", r.Status, r.Raw)
	}
}
