package topology_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apptest"
	"github.com/jooservices/network-management/internal/topology"
)

type m = map[string]any

func setup(t *testing.T) *apptest.App {
	t.Helper()
	return apptest.New(t, func(api chi.Router, a *apptest.App) {
		inventory.New(a.Pool, nil).Routes(api)
		topology.New(a.Pool, nil).Routes(api)
	})
}

func addZone(t *testing.T, app *apptest.App, name string) {
	t.Helper()
	if r := app.Owner.Write("POST", "/zones", m{"name": name}); r.Status != 201 {
		t.Fatalf("create zone %q: %d %s", name, r.Status, r.Raw)
	}
}

func addNode(t *testing.T, app *apptest.App, name, zone string, tags []string, locationID string) string {
	t.Helper()
	in := m{"name": name, "type": "server", "tags": tags}
	if zone != "" {
		in["zone"] = zone
	}
	if locationID != "" {
		in["location_id"] = locationID
	}
	r := app.Owner.Write("POST", "/nodes", in)
	if r.Status != 201 {
		t.Fatalf("create node %q: %d %s", name, r.Status, r.Raw)
	}
	return r.Body["id"].(string)
}

func addLink(t *testing.T, app *apptest.App, a, b string) string {
	t.Helper()
	r := app.Owner.Write("POST", "/links", m{"a": a, "b": b})
	if r.Status != 201 {
		t.Fatalf("create link: %d %s", r.Status, r.Raw)
	}
	return r.Body["id"].(string)
}

func TestGraphFiltersGroupsHiddenLinksAndETag(t *testing.T) {
	app := setup(t)
	addZone(t, app, "Servers")
	addZone(t, app, "Clients")
	loc := app.Owner.Write("POST", "/locations", m{"kind": "site", "name": "Office"})
	if loc.Status != 201 {
		t.Fatalf("create location: %d %s", loc.Status, loc.Raw)
	}
	a := addNode(t, app, "server-a", "Servers", []string{"core"}, loc.Body["id"].(string))
	b := addNode(t, app, "server-b", "Servers", []string{"edge"}, "")
	c := addNode(t, app, "client-c", "Clients", []string{"core"}, "")
	hidden := addLink(t, app, a, b)
	crossZone := addLink(t, app, b, c)
	if r := app.Owner.Write("PATCH", "/links/"+hidden, m{"hidden": true}); r.Status != 200 {
		t.Fatalf("hide link: %d %s", r.Status, r.Raw)
	}
	if _, err := app.Pool.Exec(context.Background(), `UPDATE nodes SET status='degraded', flags=ARRAY['unreachable'] WHERE id=$1`, a); err != nil {
		t.Fatal(err)
	}

	graph := app.Owner.Get("/topology/graph")
	if graph.Status != 200 {
		t.Fatalf("graph: %d %s", graph.Status, graph.Raw)
	}
	if len(graph.Body["nodes"].([]any)) != 3 || len(graph.Body["links"].([]any)) != 1 {
		t.Fatalf("default graph omits hidden links: %s", graph.Raw)
	}
	for _, key := range []string{"id", "a", "b", "a_port", "b_port", "kind", "speed", "confidence", "down", "hidden", "confirmed", "locked"} {
		if _, ok := graph.Body["links"].([]any)[0].(m)[key]; !ok {
			t.Errorf("graph link includes %q: %s", key, graph.Raw)
		}
	}
	if graph.Header.Get("ETag") == "" {
		t.Fatal("graph has an ETag")
	}
	if r := app.Owner.Do("GET", "/topology/graph", nil, map[string]string{"If-None-Match": graph.Header.Get("ETag")}); r.Status != 304 {
		t.Fatalf("unchanged graph: %d %s", r.Status, r.Raw)
	}

	includeHidden := app.Owner.Get("/topology/graph?include_hidden=true")
	if got := len(includeHidden.Body["links"].([]any)); got != 2 {
		t.Fatalf("include_hidden returns both links: %s", includeHidden.Raw)
	}
	byLocation := app.Owner.Get("/topology/graph?group=location")
	items := byLocation.Body["nodes"].([]any)
	var aGroup any
	for _, item := range items {
		if item.(m)["id"] == a {
			aGroup = item.(m)["group"]
		}
	}
	if aGroup != "Office" {
		t.Fatalf("location group name: %s", byLocation.Raw)
	}
	byZone := app.Owner.Get("/topology/graph?group=zone&zone=Servers")
	if len(byZone.Body["nodes"].([]any)) != 2 || byZone.Body["nodes"].([]any)[0].(m)["group"] != "Servers" {
		t.Fatalf("zone grouping and filter: %s", byZone.Raw)
	}
	byTag := app.Owner.Get("/topology/graph?tag=core&zone=Servers&group=none")
	if len(byTag.Body["nodes"].([]any)) != 1 || byTag.Body["nodes"].([]any)[0].(m)["group"] != "" {
		t.Fatalf("tag filter and no grouping: %s", byTag.Raw)
	}
	if r := app.Owner.Get("/topology/graph?type=switch"); r.Status != 200 || len(r.Body["nodes"].([]any)) != 0 {
		t.Fatalf("type filter: %d %s", r.Status, r.Raw)
	}
	byStatus := app.Owner.Get("/topology/graph?status=degraded")
	n := byStatus.Body["nodes"].([]any)[0].(m)
	if n["id"] != a || n["flags"].([]any)[0] != "unreachable" || n["status"] != "degraded" {
		t.Fatalf("node status and flags: %s", byStatus.Raw)
	}
	if r := app.Owner.Get("/topology/graph?group=host"); r.Status != 422 || !strings.Contains(r.Raw, "group") {
		t.Fatalf("invalid group: %d %s", r.Status, r.Raw)
	}
	if r := app.Owner.Get("/topology/graph?status=broken"); r.Status != 422 {
		t.Fatalf("invalid status: %d %s", r.Status, r.Raw)
	}
	if !strings.Contains(includeHidden.Raw, hidden) || !strings.Contains(graph.Raw, crossZone) {
		t.Fatalf("expected link IDs are in response: %s / %s", graph.Raw, includeHidden.Raw)
	}
}

func TestPathAndNeighbourFocus(t *testing.T) {
	app := setup(t)
	a := addNode(t, app, "a", "", nil, "")
	b := addNode(t, app, "b", "", nil, "")
	c := addNode(t, app, "c", "", nil, "")
	d := addNode(t, app, "d", "", nil, "")
	ab := addLink(t, app, a, b)
	bc := addLink(t, app, b, c)
	ad := addLink(t, app, a, d)
	dc := addLink(t, app, d, c)
	ac := addLink(t, app, a, c)
	if _, err := app.Pool.Exec(context.Background(), `UPDATE links SET kind='hypervisor' WHERE id=$1`, ab); err != nil {
		t.Fatal(err)
	}
	if _, err := app.Pool.Exec(context.Background(), `UPDATE links SET hidden=true WHERE id=$1`, ac); err != nil {
		t.Fatal(err)
	}
	path := app.Owner.Get("/topology/path?from=" + a + "&to=" + c)
	if path.Status != 200 || len(path.Body["nodes"].([]any)) != 3 {
		t.Fatalf("shortest path: %d %s", path.Status, path.Raw)
	}
	pathNodes := path.Body["nodes"].([]any)
	pathLinks := path.Body["links"].([]any)
	if pathNodes[0] != a || pathNodes[1] != d || pathNodes[2] != c || pathLinks[0] != ad || pathLinks[1] != dc {
		t.Fatalf("equal paths prefer fewer virtual hops and ignore hidden links: got %v via %v; want %s -> %s -> %s via %s,%s (virtual=%s hidden=%s)", pathNodes, pathLinks, a, d, c, ad, dc, ab, ac)
	}
	focus := app.Owner.Get("/topology/neighbours/" + a + "?depth=1")
	if focus.Status != 200 || len(focus.Body["nodes"].([]any)) != 3 || len(focus.Body["links"].([]any)) != 2 {
		t.Fatalf("one-hop focus includes only usable adjacent nodes: %d %s", focus.Status, focus.Raw)
	}
	if len(app.Owner.Get("/topology/neighbours/" + a + "?depth=2").Body["nodes"].([]any)) != 4 {
		t.Fatal("two-hop focus reaches nodes connected over usable links")
	}
	for _, query := range []string{"", "depth=foo", "depth=0", "depth=4"} {
		path := "/topology/neighbours/" + a
		if query != "" {
			path += "?" + query
		}
		if r := app.Owner.Get(path); r.Status != 422 {
			t.Errorf("invalid neighbour depth %q: %d %s", query, r.Status, r.Raw)
		}
	}
	for _, path := range []string{"/topology/path", "/topology/path?from=" + a, "/topology/path?to=" + c} {
		if r := app.Owner.Get(path); r.Status != 422 {
			t.Errorf("missing path endpoint %q: %d %s", path, r.Status, r.Raw)
		}
	}
	if _, err := app.Pool.Exec(context.Background(), `UPDATE links SET down=true WHERE id=$1`, ad); err != nil {
		t.Fatal(err)
	}
	if _, err := app.Pool.Exec(context.Background(), `UPDATE links SET down=true WHERE id=$1`, bc); err != nil {
		t.Fatal(err)
	}
	if r := app.Owner.Get("/topology/path?from=" + a + "&to=" + c); r.Status != 200 || len(r.Body["nodes"].([]any)) != 0 || len(r.Body["links"].([]any)) != 0 {
		t.Fatalf("no route is an empty 200: %d %s", r.Status, r.Raw)
	}
}

func TestScopedGraphPathNeighboursAndLayouts(t *testing.T) {
	app := setup(t)
	addZone(t, app, "Servers")
	addZone(t, app, "Remote")
	a := addNode(t, app, "visible", "Servers", nil, "")
	b := addNode(t, app, "hidden", "Remote", nil, "")
	addLink(t, app, a, b)
	viewer := app.User("Viewer", "zone:Servers")
	graph := viewer.Get("/topology/graph")
	if graph.Status != 200 || len(graph.Body["nodes"].([]any)) != 1 || len(graph.Body["links"].([]any)) != 0 {
		t.Fatalf("zone scope filters nodes and cross-zone links: %d %s", graph.Status, graph.Raw)
	}
	if r := viewer.Get("/topology/path?from=" + a + "&to=" + b); r.Status != 404 {
		t.Fatalf("path to invisible node: %d %s", r.Status, r.Raw)
	}
	if r := viewer.Get("/topology/neighbours/" + b + "?depth=1"); r.Status != 404 {
		t.Fatalf("invisible focus root: %d %s", r.Status, r.Raw)
	}
	created := viewer.Write("POST", "/topology/layouts", m{"name": "visible-only", "positions": m{a: m{"x": 1, "y": 2}}})
	if created.Status != 201 {
		t.Fatalf("scoped user can save own readable layout: %d %s", created.Status, created.Raw)
	}
	if r := viewer.Write("POST", "/topology/layouts", m{"name": "contains-remote", "positions": m{b: m{"x": 1, "y": 2}}}); r.Status != 404 {
		t.Fatalf("layout cannot read an out-of-scope node: %d %s", r.Status, r.Raw)
	}
	if r := viewer.Get("/topology/layouts"); r.Status != 200 || len(r.Body["items"].([]any)) != 1 {
		t.Fatalf("scoped layout listing: %d %s", r.Status, r.Raw)
	}
	if r := viewer.Write("DELETE", "/topology/layouts/"+created.Body["id"].(string), nil); r.Status != 204 {
		t.Fatalf("scoped user can delete own layout: %d %s", r.Status, r.Raw)
	}
}

func TestLayoutsSaveApplyAuditOwnershipAndValidation(t *testing.T) {
	app := setup(t)
	addZone(t, app, "Servers")
	addZone(t, app, "Remote")
	a := addNode(t, app, "server", "Servers", nil, "")
	b := addNode(t, app, "remote", "Remote", nil, "")
	_, err := app.Pool.Exec(context.Background(), `UPDATE nodes SET pos_x=1, pos_y=1 WHERE id IN ($1,$2)`, a, b)
	if err != nil {
		t.Fatal(err)
	}
	positions := m{a: m{"x": 10.5, "y": -2}, b: m{"x": 20, "y": 30}}
	created := app.Owner.Write("POST", "/topology/layouts", m{"name": "Main map", "positions": positions})
	if created.Status != 201 {
		t.Fatalf("create layout: %d %s", created.Status, created.Raw)
	}
	layoutID := created.Body["id"].(string)
	if r := app.Owner.Write("POST", "/topology/layouts", m{"name": "Main map", "positions": positions}); r.Status != 409 {
		t.Fatalf("unique name: %d %s", r.Status, r.Raw)
	}
	if r := app.User("Viewer", "all").Write("DELETE", "/topology/layouts/"+layoutID, nil); r.Status != 404 {
		t.Fatalf("another user cannot delete layout: %d %s", r.Status, r.Raw)
	}
	apply := app.Owner.Write("POST", "/topology/layouts/"+layoutID+"/apply", nil)
	if apply.Status != 200 || apply.Body["updated_nodes"].(float64) != 2 {
		t.Fatalf("apply: %d %s", apply.Status, apply.Raw)
	}
	var ax, ay, bx, by float64
	if err := app.Pool.QueryRow(context.Background(), `SELECT pos_x,pos_y FROM nodes WHERE id=$1`, a).Scan(&ax, &ay); err != nil {
		t.Fatal(err)
	}
	if err := app.Pool.QueryRow(context.Background(), `SELECT pos_x,pos_y FROM nodes WHERE id=$1`, b).Scan(&bx, &by); err != nil {
		t.Fatal(err)
	}
	if ax != 10.5 || ay != -2 || bx != 20 || by != 30 {
		t.Fatalf("positions applied: %v %v %v %v", ax, ay, bx, by)
	}
	entries, _, err := audit.List(context.Background(), app.Pool, audit.Filter{ActionLike: "topology.layout."})
	if err != nil || len(entries) != 2 || entries[0].Action != "topology.layout.applied" || entries[1].Action != "topology.layout.created" {
		t.Fatalf("create and apply are audited: %+v %v", entries, err)
	}
	if r := app.Owner.Write("POST", "/topology/layouts", m{"name": "", "positions": m{}}); r.Status != 422 || !strings.Contains(r.Raw, "name") {
		t.Fatalf("name required: %d %s", r.Status, r.Raw)
	}
	if r := app.Owner.Write("POST", "/topology/layouts", m{"name": strings.Repeat("x", 101), "positions": m{}}); r.Status != 422 {
		t.Fatalf("name length: %d %s", r.Status, r.Raw)
	}
	if r := app.Owner.Write("POST", "/topology/layouts", m{"name": "missing-positions"}); r.Status != 422 {
		t.Fatalf("positions required: %d %s", r.Status, r.Raw)
	}
	if r := app.Owner.Write("POST", "/topology/layouts", m{"name": "bad-node-id", "positions": m{"not-a-uuid": m{"x": 1, "y": 2}}}); r.Status != 422 {
		t.Fatalf("position node ID validation: %d %s", r.Status, r.Raw)
	}
	if r := app.Owner.Write("POST", "/topology/layouts", m{"name": "missing-coordinate", "positions": m{a: m{"x": 1}}}); r.Status != 422 {
		t.Fatalf("position coordinate validation: %d %s", r.Status, r.Raw)
	}
	if r := app.Owner.Write("POST", "/topology/layouts", []byte(`{"name":"bad-json","positions":{},"extra":true}`)); r.Status != 400 {
		t.Fatalf("unknown layout field: %d %s", r.Status, r.Raw)
	}
	if r := app.Owner.Write("POST", "/topology/layouts/00000000-0000-0000-0000-000000000000/apply", nil); r.Status != 404 {
		t.Fatalf("missing layout: %d %s", r.Status, r.Raw)
	}
	if r := app.Owner.Write("DELETE", "/topology/layouts/"+layoutID, nil); r.Status != 204 {
		t.Fatalf("delete own layout: %d %s", r.Status, r.Raw)
	}
	entries, _, err = audit.List(context.Background(), app.Pool, audit.Filter{ActionLike: "topology.layout."})
	if err != nil || len(entries) != 3 || entries[0].Action != "topology.layout.deleted" {
		t.Fatalf("delete is audited: %+v %v", entries, err)
	}
}

func TestLayoutApplyHonoursZoneWriteScope(t *testing.T) {
	app := setup(t)
	addZone(t, app, "Servers")
	addZone(t, app, "Remote")
	a := addNode(t, app, "server", "Servers", nil, "")
	b := addNode(t, app, "remote", "Remote", nil, "")
	// A layout remains personal; create this one as the scoped user, and add a legacy out-of-scope position to exercise apply filtering.
	scoped := app.User("Operator", "zone:Servers")
	own := scoped.Write("POST", "/topology/layouts", m{"name": "scoped", "positions": m{a: m{"x": 50, "y": 60}}})
	if own.Status != 201 {
		t.Fatalf("scoped layout create: %d %s", own.Status, own.Raw)
	}
	if _, err := app.Pool.Exec(context.Background(), `UPDATE topology_layouts SET positions=$2::jsonb WHERE id=$1`, own.Body["id"], fmt.Sprintf(`{"%s":{"x":50,"y":60},"%s":{"x":70,"y":80}}`, a, b)); err != nil {
		t.Fatal(err)
	}
	apply := scoped.Write("POST", "/topology/layouts/"+own.Body["id"].(string)+"/apply", nil)
	if apply.Status != 200 || apply.Body["updated_nodes"].(float64) != 1 {
		t.Fatalf("only writable zone nodes are changed: %d %s", apply.Status, apply.Raw)
	}
	var ax, bx *float64
	if err := app.Pool.QueryRow(context.Background(), `SELECT pos_x FROM nodes WHERE id=$1`, a).Scan(&ax); err != nil {
		t.Fatal(err)
	}
	if err := app.Pool.QueryRow(context.Background(), `SELECT pos_x FROM nodes WHERE id=$1`, b).Scan(&bx); err != nil {
		t.Fatal(err)
	}
	if ax == nil || *ax != 50 || bx != nil {
		t.Fatalf("zone scope applied to position write: %v %v", ax, bx)
	}
	if r := app.User("Operator", "zone:Remote").Write("POST", "/topology/layouts/"+own.Body["id"].(string)+"/apply", nil); r.Status != 404 {
		t.Fatalf("other user cannot apply a private layout: %d %s", r.Status, r.Raw)
	}
}

func TestEndpointPermissionsAndScopedReaderEndpoints(t *testing.T) {
	app := setup(t)
	if _, err := app.Pool.Exec(context.Background(), `INSERT INTO roles (name, description, permissions) VALUES ('NoAccess','No topology permissions','{}')`); err != nil {
		t.Fatal(err)
	}
	noAccess := app.User("NoAccess", "all")
	id := "00000000-0000-0000-0000-000000000001"
	for _, tc := range []struct {
		method, path string
		body         any
	}{
		{"GET", "/topology/graph", nil},
		{"GET", "/topology/path?from=" + id + "&to=" + id, nil},
		{"GET", "/topology/neighbours/" + id + "?depth=1", nil},
		{"GET", "/topology/layouts", nil},
		{"POST", "/topology/layouts", m{"name": "x", "positions": m{}}},
		{"DELETE", "/topology/layouts/" + id, nil},
		{"POST", "/topology/layouts/" + id + "/apply", nil},
	} {
		r := noAccess.Do(tc.method, tc.path, tc.body, map[string]string{"X-CSRF-Token": noAccess.Cookies[identity.CSRFCookie]})
		if r.Status != 403 {
			t.Errorf("%s %s requires a permission: %d %s", tc.method, tc.path, r.Status, r.Raw)
		}
	}
	viewer := app.User("Viewer", "all")
	if r := viewer.Write("POST", "/topology/layouts/"+id+"/apply", nil); r.Status != 403 {
		t.Errorf("apply requires node.write: %d %s", r.Status, r.Raw)
	}
	if r := viewer.Get("/topology/layouts"); r.Status != 200 {
		t.Errorf("node.read user can list layouts: %d %s", r.Status, r.Raw)
	}
	if r := viewer.Write("POST", "/topology/layouts", m{"name": "viewer-layout", "positions": m{}}); r.Status != 201 {
		t.Errorf("node.read user can save own layout: %d %s", r.Status, r.Raw)
	}
	if r := viewer.Write("DELETE", "/topology/layouts/"+id, nil); r.Status != 404 {
		t.Errorf("delete only finds own layout: %d %s", r.Status, r.Raw)
	}
}

func TestGraph2000Nodes4000LinksUnder300ms(t *testing.T) {
	app := setup(t)
	_, err := app.Pool.Exec(context.Background(), `
		INSERT INTO nodes (id,name,type_id,zone_id,status,tags)
		SELECT ('10000000-0000-7000-8000-' || lpad(to_hex(i),12,'0'))::uuid,
		       'perf-node-' || i, 'server', (SELECT id FROM zones WHERE name='Unassigned'), 'online', ARRAY['perf']
		FROM generate_series(1,2000) AS i`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = app.Pool.Exec(context.Background(), `
		INSERT INTO links (id,a_node,b_node,a_port,b_port,speed,kind,confidence,confirmed)
		SELECT ('20000000-0000-7000-8000-' || lpad(to_hex(i),12,'0'))::uuid,
		       ('10000000-0000-7000-8000-' || lpad(to_hex(((i-1)%2000)+1),12,'0'))::uuid,
		       ('10000000-0000-7000-8000-' || lpad(to_hex((i%2000)+1),12,'0'))::uuid,
		       'a' || i, 'b' || i, '1G', 'lldp', 0.8, true
		FROM generate_series(1,4000) AS i`)
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodGet, app.Server.URL+"/api/v1/topology/graph?group=none", nil)
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range app.Owner.Cookies {
		req.AddCookie(&http.Cookie{Name: name, Value: value})
	}
	started := time.Now()
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	elapsed := time.Since(started)
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 200 || len(body["nodes"].([]any)) != 2000 || len(body["links"].([]any)) != 4000 {
		t.Fatalf("seeded graph: %d nodes / %d links: %d %s", len(body["nodes"].([]any)), len(body["links"].([]any)), res.StatusCode, string(raw[:min(512, len(raw))]))
	}
	if budget := 300 * time.Millisecond * timingFactor; elapsed >= budget {
		t.Fatalf("2,000 nodes and 4,000 links took %s; want under %s", elapsed, budget)
	}
}

func TestLinkDetailAndDeleteManualLink(t *testing.T) {
	app := setup(t)
	a := addNode(t, app, "sw-a", "", nil, "")
	b := addNode(t, app, "sw-b", "", nil, "")
	id := addLink(t, app, a, b)

	d := app.Owner.Get("/topology/links/" + id)
	if d.Status != 200 {
		t.Fatalf("link detail: %d %s", d.Status, d.Raw)
	}
	ev, _ := d.Body["evidence"].([]any)
	if len(ev) != 1 || !strings.Contains(ev[0].(map[string]any)["text"].(string), "Added by a person") {
		t.Fatalf("evidence: %s", d.Raw)
	}
	if d.Body["first_seen_at"] == nil {
		t.Fatalf("first_seen_at missing: %s", d.Raw)
	}
	if r := app.Owner.Get("/topology/links/not-a-uuid"); r.Status != 404 || r.Body["code"] != "link_not_found" {
		t.Fatalf("bad id: %d %s", r.Status, r.Raw)
	}

	if _, err := app.Pool.Exec(context.Background(), `UPDATE links SET kind='lldp' WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if r := app.Owner.Write("DELETE", "/links/"+id, nil); r.Status != 409 || r.Body["code"] != "link_not_manual" {
		t.Fatalf("delete discovered link: %d %s", r.Status, r.Raw)
	}
	if _, err := app.Pool.Exec(context.Background(), `UPDATE links SET kind='manual' WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if r := app.Owner.Write("DELETE", "/links/"+id, nil); r.Status != 204 {
		t.Fatalf("delete manual link: %d %s", r.Status, r.Raw)
	}
	if r := app.Owner.Get("/topology/links/" + id); r.Status != 404 || r.Body["code"] != "link_not_found" {
		t.Fatalf("deleted link: %d %s", r.Status, r.Raw)
	}
	if r := app.Owner.Write("DELETE", "/links/"+id, nil); r.Status != 404 {
		t.Fatalf("delete twice: %d %s", r.Status, r.Raw)
	}
}
