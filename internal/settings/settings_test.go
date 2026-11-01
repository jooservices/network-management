package settings_test

import (
	"context"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apptest"
	"github.com/jooservices/network-management/internal/platform/db/dbtest"
	"github.com/jooservices/network-management/internal/settings"
)

type m = map[string]any

func setup(t *testing.T, env map[string]string) (*apptest.App, *settings.Service) {
	t.Helper()
	var svc *settings.Service
	app := apptest.New(t, func(api chi.Router, a *apptest.App) {
		svc = settings.New(a.Pool).WithEnv(func(k string) string { return env[k] })
		svc.Routes(api)
	})
	return app, svc
}

func find(t *testing.T, body map[string]any, key string) map[string]any {
	t.Helper()
	for _, s := range body["sections"].([]any) {
		for _, it := range s.(map[string]any)["items"].([]any) {
			if it.(map[string]any)["key"] == key {
				return it.(map[string]any)
			}
		}
	}
	t.Fatalf("setting %s not listed", key)
	return nil
}

func TestEveryDefaultIsValidAndListedBySection(t *testing.T) {
	app, _ := setup(t, nil)
	r := app.Owner.Get("/settings")
	if r.Status != 200 || len(r.Body["sections"].([]any)) != 6 {
		t.Fatalf("sections: %d %s", r.Status, r.Raw)
	}
	for _, d := range settings.Registry {
		it := find(t, r.Body, d.Key)
		if it["source"] != "default" || it["editable"] != true || it["description"] == "" {
			t.Errorf("%s: %v", d.Key, it)
		}
	}
	// the defaults are themselves accepted by the validator
	all := m{}
	for _, d := range settings.Registry {
		all[d.Key] = d.Default
	}
	if u := app.Owner.Write("PATCH", "/settings", m{"values": all}); u.Status != 200 {
		t.Fatalf("defaults must validate: %d %s", u.Status, u.Raw)
	}
}

func TestUpdateResetAndAudit(t *testing.T) {
	app, svc := setup(t, nil)
	o := app.Owner
	u := o.Write("PATCH", "/settings", m{"values": m{"status.interval_seconds": 20, "organisation.time_zone": "Asia/Ho_Chi_Minh"}})
	if u.Status != 200 {
		t.Fatalf("update: %d %s", u.Status, u.Raw)
	}
	it := find(t, u.Body, "status.interval_seconds")
	if it["value"].(float64) != 20 || it["source"] != "custom" {
		t.Fatalf("custom value: %v", it)
	}
	if v, _ := svc.Int(context.Background(), "status.interval_seconds"); v != 20 {
		t.Fatalf("Int getter: %d", v)
	}
	if r := o.Write("PATCH", "/settings", m{"values": m{"status.interval_seconds": nil}}); find(t, r.Body, "status.interval_seconds")["source"] != "default" {
		t.Fatalf("null resets to default: %s", r.Raw)
	}
	entries, _, _ := audit.List(context.Background(), app.Pool, audit.Filter{ActionLike: "settings."})
	if len(entries) != 2 || entries[len(entries)-1].Action != "settings.updated" {
		t.Fatalf("each change is audited: %+v", entries)
	}
	if o.Write("PATCH", "/settings", m{"values": m{"status.flap_changes": 5}}).Status != 200 {
		t.Fatal("setting the default again is fine")
	}
	after, _, _ := audit.List(context.Background(), app.Pool, audit.Filter{ActionLike: "settings."})
	if len(after) != 2 {
		t.Fatalf("a no-op change must not create an audit entry: %d", len(after))
	}
}

func TestValidation(t *testing.T) {
	app, _ := setup(t, nil)
	o := app.Owner
	for name, v := range map[string]m{
		"status.interval_seconds":     {"status.interval_seconds": 5},
		"status.fail_threshold":       {"status.fail_threshold": "three"},
		"organisation.time_zone":      {"organisation.time_zone": "Mars/Base"},
		"organisation.date_format":    {"organisation.date_format": "yyyy"},
		"nope.setting":                {"nope.setting": 1},
		"status.latency_threshold_ms": {"status.latency_threshold_ms": 10.5},
	} {
		r := o.Write("PATCH", "/settings", m{"values": v})
		if r.Status != 422 || !strings.Contains(r.Raw, "values."+name) {
			t.Errorf("%s: %d %s", name, r.Status, r.Raw)
		}
	}
	if r := o.Write("PATCH", "/settings", m{"values": m{"discovery.review_confidence": 95}}); r.Status != 422 {
		t.Fatalf("review must stay below auto-accept: %d %s", r.Status, r.Raw)
	}
	if r := o.Write("PATCH", "/settings", m{"values": m{"security.session_idle_minutes": 240, "security.session_absolute_hours": 1}}); r.Status != 422 {
		t.Fatalf("idle longer than the absolute limit: %d %s", r.Status, r.Raw)
	}
	r := o.Write("PATCH", "/settings", m{"values": m{"status.interval_seconds": 45, "status.fail_threshold": 99}})
	if r.Status != 422 {
		t.Fatalf("all or nothing: %d", r.Status)
	}
	if find(t, o.Get("/settings").Body, "status.interval_seconds")["source"] != "default" {
		t.Fatal("a refused request must change nothing")
	}
	if r := o.Write("PATCH", "/settings", m{"values": m{}}); r.Status != 400 {
		t.Fatalf("empty body: %d", r.Status)
	}
}

func TestServerConfigPinsAValue(t *testing.T) {
	app, _ := setup(t, map[string]string{"NETMGMT_SETTING_STATUS_INTERVAL_SECONDS": "120", "NETMGMT_SETTING_VAULT_REVEAL_HIDE_SECONDS": "banana"})
	it := find(t, app.Owner.Get("/settings").Body, "status.interval_seconds")
	if it["value"].(float64) != 120 || it["source"] != "server" || it["editable"] != false {
		t.Fatalf("pinned: %v", it)
	}
	r := app.Owner.Write("PATCH", "/settings", m{"values": m{"status.interval_seconds": 30}})
	if r.Status != 409 || r.Code() != "setting_set_by_server" || !strings.Contains(r.Raw, "NETMGMT_SETTING_STATUS_INTERVAL_SECONDS") {
		t.Fatalf("read-only: %d %s", r.Status, r.Raw)
	}
	if find(t, app.Owner.Get("/settings").Body, "vault.reveal_hide_seconds")["source"] != "default" {
		t.Fatal("an invalid server value is ignored")
	}
}

func TestPermissions(t *testing.T) {
	app, _ := setup(t, nil)
	if r := app.User("Viewer", "all").Get("/settings"); r.Status != 200 {
		t.Fatalf("a Viewer may read: %d", r.Status)
	}
	op := app.User("Operator", "all")
	if r := op.Write("PATCH", "/settings", m{"values": m{"status.interval_seconds": 30}}); r.Status != 403 {
		t.Fatalf("only the Owner changes settings: %d", r.Status)
	}
}

func TestBeforeSetupEverySettingHasItsDefault(t *testing.T) {
	pool := dbtest.Pool(t) // migrated, but no organisation exists yet
	svc := settings.New(pool)
	v, err := svc.Int(context.Background(), "status.interval_seconds")
	if err != nil || v != 30 {
		t.Fatalf("default before setup: %d %v", v, err)
	}
	tz, err := svc.Get(context.Background(), "organisation.time_zone")
	if err != nil || tz != "UTC" {
		t.Fatalf("time zone before setup: %v %v", tz, err)
	}
	if _, err := svc.Update(context.Background(), &identity.Principal{Name: "x"}, map[string]any{"status.interval_seconds": 20}); err == nil {
		t.Fatal("changing settings before setup must be refused")
	}
}
