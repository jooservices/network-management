package onboarding_test

import (
	"context"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/onboarding"
	"github.com/jooservices/network-management/internal/platform/apptest"
)

type m = map[string]any

func setup(t *testing.T) *apptest.App {
	return apptest.New(t, func(api chi.Router, a *apptest.App) { onboarding.New(a.Pool, true).Routes(api) })
}

func steps(r apptest.Resp) map[string]m {
	out := map[string]m{}
	for _, s := range r.Body["steps"].([]any) {
		out[s.(m)["id"].(string)] = s.(m)
	}
	return out
}

func TestStepsFollowTheDataAndThePermissions(t *testing.T) {
	app := setup(t)
	o := app.Owner
	r := o.Get("/onboarding")
	st := steps(r)
	if r.Status != 200 || len(st) != 5 || r.Body["dismissed"] != false || r.Body["firstRun"] != nil {
		t.Fatalf("fresh install: %s", r.Raw)
	}
	for id, s := range st {
		if s["done"] != false || s["link"] == "" {
			t.Fatalf("%s: %v", id, s)
		}
	}
	// facts turn steps on
	if _, err := app.Pool.Exec(bg(), `INSERT INTO discovery_targets (id, name, zone_id, cidrs) SELECT gen_random_uuid(), 't', id, ARRAY['10.0.0.0/24'] FROM zones LIMIT 1`); err != nil {
		t.Fatal(err)
	}
	if steps(o.Get("/onboarding"))["targets"]["done"] != true {
		t.Fatal("a target completes the targets step")
	}
	op := steps(app.User("Operator", "all").Get("/onboarding"))
	if _, ok := op["hypervisors"]; ok {
		t.Fatal("the hypervisor step is the Owner's")
	}
	if len(op) != 4 {
		t.Fatalf("operator steps: %v", op)
	}
	if v := app.User("Viewer", "all").Get("/onboarding"); len(v.Body["steps"].([]any)) != 0 {
		t.Fatalf("a Viewer has no steps: %s", v.Raw)
	}
}

func TestDismissReopenSkipAndPermissions(t *testing.T) {
	app := setup(t)
	o := app.Owner
	if x := o.Write("POST", "/onboarding/dismiss", nil); x.Status != 204 {
		t.Fatalf("dismiss: %d %s", x.Status, x.Raw)
	}
	if o.Get("/onboarding").Body["dismissed"] != true {
		t.Fatal("dismissed")
	}
	o.Write("POST", "/onboarding/reopen", nil)
	if o.Get("/onboarding").Body["dismissed"] != false {
		t.Fatal("reopened")
	}
	if x := o.Write("POST", "/onboarding/steps/hypervisors/skip", nil); x.Status != 204 {
		t.Fatalf("skip: %d", x.Status)
	}
	if steps(o.Get("/onboarding"))["hypervisors"]["skipped"] != true {
		t.Fatal("skipped flag")
	}
	viewer := app.User("Viewer", "all")
	if x := viewer.Write("POST", "/onboarding/dismiss", nil); x.Status != 403 {
		t.Fatalf("Viewer: %d", x.Status)
	}
	op := app.User("Operator", "all")
	if x := op.Write("POST", "/onboarding/steps/hypervisors/skip", nil); x.Status != 403 {
		t.Fatalf("only the Owner skips the hypervisor step: %d", x.Status)
	}
}

func bg() context.Context { return context.Background() }
