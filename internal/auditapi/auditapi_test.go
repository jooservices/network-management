package auditapi_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/auditapi"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apptest"
)

type m = map[string]any

func setup(t *testing.T) *apptest.App {
	return apptest.New(t, func(api chi.Router, a *apptest.App) {
		inventory.New(a.Pool, nil).Routes(api)
		auditapi.New(a.Pool).Routes(api)
	})
}

func TestListFiltersPagingAndExport(t *testing.T) {
	app := setup(t)
	o := app.Owner
	n := o.Write("POST", "/nodes", m{"name": "sw-1", "type": "switch"}).Body["id"].(string)
	o.Write("POST", "/nodes", m{"name": "sw-2", "type": "switch"})
	all := o.Get("/audit?limit=2")
	if all.Status != 200 || len(all.Body["items"].([]any)) != 2 || all.Body["next_cursor"] == "" {
		t.Fatalf("first page: %s", all.Raw)
	}
	next := o.Get("/audit?limit=2&cursor=" + all.Body["next_cursor"].(string))
	if next.Status != 200 || len(next.Body["items"].([]any)) == 0 {
		t.Fatalf("second page: %s", next.Raw)
	}
	cr := o.Get("/audit?action=node.created")
	if len(cr.Body["items"].([]any)) != 2 {
		t.Fatalf("action prefix: %s", cr.Raw)
	}
	if q := o.Get("/audit?q=sw-2").Body["items"].([]any); len(q) != 1 {
		t.Fatalf("text search: %v", q)
	}
	if x := o.Get("/audit?from=yesterday"); x.Status != 422 {
		t.Fatalf("bad time: %d", x.Status)
	}
	future := time.Now().Add(24 * time.Hour).UTC().Format(time.RFC3339)
	if x := o.Get("/audit?from=" + future).Body["items"].([]any); len(x) != 0 {
		t.Fatalf("from in the future: %v", x)
	}
	csv := o.Do("GET", "/audit/export.csv", nil, nil)
	if csv.Status != 200 || !strings.HasPrefix(csv.Header.Get("Content-Type"), "text/csv") || !strings.Contains(csv.Raw, "node.created") || !strings.HasPrefix(csv.Raw, "id,at,") {
		t.Fatalf("csv: %d %.200s", csv.Status, csv.Raw)
	}
	h := o.Get("/nodes/" + n + "/history")
	if h.Status != 200 || len(h.Body["items"].([]any)) != 1 || h.Body["items"].([]any)[0].(m)["action"] != "node.created" {
		t.Fatalf("node history: %s", h.Raw)
	}
	if o.Get("/nodes/00000000-0000-0000-0000-000000000000/history").Status != 404 {
		t.Fatal("unknown node")
	}
}

func TestVerifyDetectsTampering(t *testing.T) {
	app := setup(t)
	app.Owner.Write("POST", "/nodes", m{"name": "sw-1", "type": "switch"})
	if v := app.Owner.Get("/audit/verify"); v.Status != 200 || v.Body["intact"] != true {
		t.Fatalf("intact chain: %s", v.Raw)
	}
	// the table refuses UPDATE through a trigger, so tampering needs the trigger out of the way first
	ctx := context.Background()
	if _, err := app.Pool.Exec(ctx, `ALTER TABLE audit_events DISABLE TRIGGER USER`); err != nil {
		t.Skipf("cannot disable the trigger in this environment: %v", err)
	}
	if _, err := app.Pool.Exec(ctx, `UPDATE audit_events SET target_id = 'tampered' WHERE id = (SELECT min(id) FROM audit_events WHERE action='node.created')`); err != nil {
		t.Fatal(err)
	}
	if v := app.Owner.Get("/audit/verify"); v.Body["intact"] != false || v.Body["first_bad_id"].(float64) == 0 {
		t.Fatalf("tampering is found: %s", v.Raw)
	}
}

func TestPermissionsAndScope(t *testing.T) {
	app := setup(t)
	o := app.Owner
	app.Owner.Write("POST", "/zones", m{"name": "Servers"})
	app.Owner.Write("POST", "/zones", m{"name": "Remote"})
	a := o.Write("POST", "/nodes", m{"name": "srv", "type": "server", "zone": "Servers"}).Body["id"].(string)
	b := o.Write("POST", "/nodes", m{"name": "rem", "type": "server", "zone": "Remote"}).Body["id"].(string)
	viewer := app.User("Viewer", "all")
	if x := viewer.Get("/audit"); x.Status != 200 {
		t.Fatalf("Viewers hold audit.read: %d", x.Status)
	}
	if x := viewer.Get("/audit/verify"); x.Status != 403 {
		t.Fatalf("verify is Owner only: %d", x.Status)
	}
	scoped := app.User("Operator", "zone:Servers")
	if x := scoped.Get("/audit"); x.Status != 403 {
		t.Fatalf("the whole log needs whole-network access: %d", x.Status)
	}
	if x := scoped.Get("/nodes/" + a + "/history"); x.Status != 200 {
		t.Fatalf("own zone history: %d", x.Status)
	}
	if x := scoped.Get("/nodes/" + b + "/history"); x.Status != 404 {
		t.Fatalf("other zone is invisible: %d", x.Status)
	}
}
