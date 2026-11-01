package catalog_test

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/catalog"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apptest"
)

type m = map[string]any

func setup(t *testing.T) *apptest.App {
	t.Helper()
	return apptest.New(t, func(api chi.Router, a *apptest.App) {
		svc := catalog.New(a.Pool)
		if _, err := svc.LoadPack(context.Background()); err != nil {
			t.Fatal(err)
		}
		inventory.New(a.Pool, nil).Routes(api)
		svc.Routes(api)
	})
}

func names(r apptest.Resp) []string {
	var out []string
	for _, it := range r.Body["items"].([]any) {
		out = append(out, it.(m)["name"].(string))
	}
	return out
}

func TestPackLoadsAndIsRepeatable(t *testing.T) {
	app := setup(t)
	before := app.Owner.Get("/catalog/vendors?limit=100")
	if before.Body["total"].(float64) != 11 {
		t.Fatalf("11 pack vendors: %s", before.Raw)
	}
	svc := catalog.New(app.Pool)
	if v, err := svc.LoadPack(context.Background()); err != nil || v != "2026.11.1" {
		t.Fatalf("second load: %q %v", v, err)
	}
	after := app.Owner.Get("/catalog/vendors?limit=100")
	if after.Body["total"] != before.Body["total"] || before.Body["items"].([]any)[0].(m)["id"] != after.Body["items"].([]any)[0].(m)["id"] {
		t.Fatal("reloading the pack keeps the same rows and ids")
	}
}

func TestPlainJSONPackStillLoads(t *testing.T) {
	app := apptest.New(t, nil)
	data, err := os.ReadFile("pack/data/catalog-pack.json")
	if err != nil {
		t.Fatal(err)
	}
	version, err := catalog.NewWithPack(app.Pool, data).LoadPack(context.Background())
	if err != nil || version != "2026.11.1" {
		t.Fatalf("plain JSON pack: version %q, error %v", version, err)
	}
}

func TestCascadingPickers(t *testing.T) {
	app := setup(t)
	o := app.Owner
	if r := o.Get("/catalog/series?vendor=draytek"); r.Body["total"].(float64) != 1 || names(r)[0] != "Vigor 3900" {
		t.Fatalf("series of a vendor: %s", r.Raw)
	}
	r := o.Get("/catalog/models?vendor=draytek&series=draytek/vigor-3900")
	if r.Body["total"].(float64) != 1 {
		t.Fatalf("models: %s", r.Raw)
	}
	mdl := r.Body["items"].([]any)[0].(m)
	if mdl["platform"].(m)["name"] != "DrayOS" || mdl["category"] != "router" || mdl["vendor"].(m)["slug"] != "draytek" {
		t.Fatalf("model detail refs: %v", mdl)
	}
	d := o.Get("/catalog/models/" + mdl["id"].(string))
	if d.Status != 200 || len(d.Body["ports"].([]any)) != 2 || d.Body["sysobjectid_prefixes"].([]any)[0] != "1.3.6.1.4.1.7367" {
		t.Fatalf("detail: %d %s", d.Status, d.Raw)
	}
	if r := o.Get("/catalog/models?category=ups"); r.Body["total"].(float64) != 1 {
		t.Fatalf("category filter: %s", r.Raw)
	}
	if r := o.Get("/catalog/platforms?vendor=vmware"); names(r)[0] != "VMware ESXi" {
		t.Fatalf("platforms of a vendor: %s", r.Raw)
	}
	if r := o.Get("/catalog/models/00000000-0000-0000-0000-000000000000"); r.Status != 404 {
		t.Fatalf("unknown id: %d", r.Status)
	}
	vr := o.Get("/catalog/vendors?q=cambium")
	if vr.Status != 200 {
		t.Fatalf("vendor search: %d %s", vr.Status, vr.Raw)
	}
	v := vr.Body["items"].([]any)[0].(m)
	if v["series_count"].(float64) != 1 || v["model_count"].(float64) != 1 {
		t.Fatalf("counts on vendors: %v", v)
	}
}

func TestSearchRankingAliasesAccentsAndTypos(t *testing.T) {
	app := setup(t)
	o := app.Owner
	cases := map[string]string{
		"vigor 3912s":      "Vigor 3912S", // name
		"VIGOR3912S":       "Vigor 3912S", // alias, any case
		"Raspberry":        "Raspberry Pi 4 Model B",
		"smart ups":        "Smart-UPS",
		"viewer vsphere":   "",                  // nothing
		"EX2028":           "cnMatrix EX2028-P", // partial
		"Cambium cnMatrix": "cnMatrix EX2028-P",
		"Synologí DS925":   "DS925+", // accent insensitive
		"esxi":             "VMware ESXi host",
	}
	for q, want := range cases {
		r := o.Get("/catalog/models?q=" + strings.ReplaceAll(q, " ", "%20"))
		got := names(r)
		if want == "" {
			if len(got) != 0 {
				t.Errorf("%q should match nothing: %v", q, got)
			}
			continue
		}
		if len(got) == 0 || got[0] != want {
			t.Errorf("%q: first should be %q, got %v", q, want, got)
		}
	}
	// an exact slug or name outranks a looser match
	if got := names(o.Get("/catalog/models?q=linux%20server")); got[0] != "Linux server" {
		t.Errorf("exact first: %v", got)
	}
	if r := o.Get("/catalog/models?q=100%25_"); r.Status != 200 || r.Body["total"].(float64) != 0 {
		t.Errorf("LIKE characters are literal: %s", r.Raw)
	}
	if r := o.Get("/catalog/vendors?q=vigor"); len(names(r)) != 0 {
		t.Errorf("vendor search does not match model names: %v", names(r))
	}
	if got := names(o.Get("/catalog/vendors?q=draytek%20corp")); len(got) == 0 || got[0] != "DrayTek" {
		t.Errorf("vendor alias: %v", got)
	}
}

func TestUsedCountsAndFilters(t *testing.T) {
	app := setup(t)
	o := app.Owner
	if r := o.Get("/catalog/models?used=true"); r.Body["total"].(float64) != 0 {
		t.Fatalf("nothing used yet: %s", r.Raw)
	}
	r := o.Write("POST", "/nodes", m{"name": "sim-vigor3912s", "type": "router", "vendor": "DrayTek", "model": "Vigor3912S", "platform": "DrayOS"})
	if r.Status != 201 {
		t.Fatalf("node: %d %s", r.Status, r.Raw)
	}
	u := o.Get("/catalog/models?used=true")
	if u.Body["total"].(float64) != 1 || u.Body["items"].([]any)[0].(m)["used_count"].(float64) != 1 {
		t.Fatalf("model used by a node (alias match): %s", u.Raw)
	}
	if v := o.Get("/catalog/vendors?used=true"); v.Body["total"].(float64) != 1 {
		t.Fatalf("vendor used: %s", v.Raw)
	}
	if p := o.Get("/catalog/platforms?used=true"); p.Body["total"].(float64) != 1 {
		t.Fatalf("platform used: %s", p.Raw)
	}
	if s := o.Get("/catalog/series?used=true"); s.Body["total"].(float64) != 1 {
		t.Fatalf("series used: %s", s.Raw)
	}
	if r := o.Get("/catalog/models?source=local"); r.Body["total"].(float64) != 0 {
		t.Fatalf("source filter: %s", r.Raw)
	}
}

func TestLocalEntriesRetireAndPermissions(t *testing.T) {
	app := setup(t)
	o := app.Owner
	if r := o.Write("POST", "/catalog/models", m{}); r.Status != 422 {
		t.Fatalf("validation: %d %s", r.Status, r.Raw)
	}
	if r := o.Write("POST", "/catalog/models", m{"name": "Zed 9000", "vendor": "nobody", "category": "toaster"}); r.Status != 422 || !strings.Contains(r.Raw, "category") || !strings.Contains(r.Raw, "vendor") {
		t.Fatalf("unknown vendor and category: %d %s", r.Status, r.Raw)
	}
	v := o.Write("POST", "/catalog/vendors", m{"name": "Zed Networks", "aliases": []string{"Zed Net"}})
	if v.Status != 201 || v.Body["slug"] != "local/zed-networks" || v.Body["source"] != "local" || v.Body["needs_review"] != true {
		t.Fatalf("local vendor: %d %s", v.Status, v.Raw)
	}
	if r := o.Write("POST", "/catalog/vendors", m{"name": "Zed Networks"}); r.Status != 409 || r.Code() != "catalog_slug_taken" {
		t.Fatalf("duplicate: %d %s", r.Status, r.Raw)
	}
	mdl := o.Write("POST", "/catalog/models", m{"name": "Zed 9000", "vendor": "local/zed-networks", "category": "switch", "ports": []m{{"type": "RJ45", "speed": "1G", "count": 48}}})
	if mdl.Status != 201 || mdl.Body["vendor"].(m)["name"] != "Zed Networks" {
		t.Fatalf("local model: %d %s", mdl.Status, mdl.Raw)
	}
	if r := o.Get("/catalog/models?needs_review=true&source=local"); r.Body["total"].(float64) != 1 {
		t.Fatalf("review filter: %s", r.Raw)
	}
	id := mdl.Body["id"].(string)
	if r := o.Write("POST", "/catalog/models/"+id+"/retire", nil); r.Status != 200 || r.Body["retired"] != true {
		t.Fatalf("retire: %d %s", r.Status, r.Raw)
	}
	if r := o.Get("/catalog/models?q=zed"); r.Body["total"].(float64) != 0 {
		t.Fatalf("retired hidden from pickers: %s", r.Raw)
	}
	if r := o.Get("/catalog/models?q=zed&include_retired=true"); r.Body["total"].(float64) != 1 {
		t.Fatalf("retired still reachable: %s", r.Raw)
	}
	if o.Get("/catalog/models/"+id).Status != 200 {
		t.Fatal("detail still works for a retired entry")
	}
	if r := o.Write("POST", "/catalog/models/"+id+"/restore", nil); r.Body["retired"] != false {
		t.Fatalf("restore: %s", r.Raw)
	}
	pack := o.Get("/catalog/vendors?q=draytek").Body["items"].([]any)[0].(m)["id"].(string)
	if r := o.Write("POST", "/catalog/vendors/"+pack+"/retire", nil); r.Status != 409 || r.Code() != "catalog_pack_entry" {
		t.Fatalf("pack entries are fixed: %d %s", r.Status, r.Raw)
	}
	viewer := app.User("Viewer", "all")
	if viewer.Get("/catalog/models").Status != 200 {
		t.Fatal("a Viewer can browse")
	}
	if r := viewer.Write("POST", "/catalog/vendors", m{"name": "X"}); r.Status != 403 {
		t.Fatalf("a Viewer cannot add: %d", r.Status)
	}
}

func TestPackInfoReportsVersionAndCounts(t *testing.T) {
	app := setup(t)
	app.Owner.Write("POST", "/catalog/vendors", m{"name": "Acme Net"})
	r := app.Owner.Get("/catalog/pack")
	if r.Status != 200 || r.Body["version"] != "2026.11.1" || r.Body["source"] != "embedded" {
		t.Fatalf("pack info: %d %s", r.Status, r.Raw)
	}
	counts := r.Body["counts"].(m)
	if counts["vendors"].(float64) != 11 || counts["models"].(float64) < 1 {
		t.Fatalf("counts: %s", r.Raw)
	}
	if r.Body["local_counts"].(m)["vendors"].(float64) != 1 {
		t.Fatalf("one local vendor: %s", r.Raw)
	}
}
