package seed_test

import (
	"context"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apptest"
	"github.com/jooservices/network-management/internal/seed"
)

func TestSampleLabLoadsOnceAndIsRepeatable(t *testing.T) {
	var inv *inventory.Service
	app := apptest.New(t, func(api chi.Router, a *apptest.App) { inv = inventory.New(a.Pool, nil); inv.Routes(api) })
	res, err := seed.SampleLab(context.Background(), inv)
	if err != nil {
		t.Fatal(err)
	}
	if res.Nodes != 23 || res.Zones != 4 || res.Subnets != 5 || res.Links != 22 || res.Locations != 7 {
		t.Fatalf("first run: %+v", res)
	}
	sum := app.Owner.Get("/summary")
	if sum.Body["total"].(float64) != 23 {
		t.Fatalf("summary: %s", sum.Raw)
	}
	vms := app.Owner.Get("/nodes?type=vm&limit=50")
	if vms.Body["total"].(float64) != 6 {
		t.Fatalf("six VMs: %s", vms.Raw)
	}
	for _, it := range vms.Body["items"].([]any) {
		if it.(map[string]any)["host_id"] == nil {
			t.Fatalf("every VM has a host: %v", it)
		}
	}
	vigor := app.Owner.Get("/nodes?q=sim-vigor3912s").Body["items"].([]any)[0].(map[string]any)
	if len(vigor["ips"].([]any)) != 2 || len(vigor["services"].([]any)) != 2 || vigor["vendor"] != "DrayTek" {
		t.Fatalf("detail: %v", vigor)
	}
	again, err := seed.SampleLab(context.Background(), inv)
	if err != nil {
		t.Fatal(err)
	}
	if again.Nodes != 0 || again.Skipped != 23 || again.Zones != 0 || again.Locations != 0 {
		t.Fatalf("second run must change nothing: %+v", again)
	}
	if app.Owner.Get("/summary").Body["total"].(float64) != 23 {
		t.Fatal("no duplicates")
	}
}
