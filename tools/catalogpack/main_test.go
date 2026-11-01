package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/jooservices/network-management/internal/catalog"
	"github.com/jooservices/network-management/internal/platform/apptest"
)

func fixtureOptions() buildOptions {
	return buildOptions{
		SourceDir:     "testdata/device-library",
		OverlayDir:    "testdata/overlay",
		Version:       "2026.11.1",
		SourceCommit:  "fixture-netbox-commit",
		OverlayCommit: "fixture-overlay-commit",
	}
}

func buildFixture(t *testing.T) buildOutput {
	t.Helper()
	out, err := buildPack(fixtureOptions())
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func unpackPack(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	r, err := gzip.NewReader(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	data, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	var pack map[string]any
	if err := json.Unmarshal(data, &pack); err != nil {
		t.Fatal(err)
	}
	return pack
}

func TestBuildReproducibleGolden(t *testing.T) {
	first := buildFixture(t)
	second := buildFixture(t)
	if !bytes.Equal(first.PackGzip, second.PackGzip) || !bytes.Equal(first.Manifest, second.Manifest) {
		t.Fatal("identical inputs produced different output bytes")
	}
	goldenDir := filepath.Join("testdata", "golden")
	wantPack, err := os.ReadFile(filepath.Join(goldenDir, first.PackName))
	if err != nil {
		t.Fatal(err)
	}
	wantManifest, err := os.ReadFile(filepath.Join(goldenDir, "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(first.PackGzip, wantPack) {
		t.Fatal("pack differs from golden file")
	}
	if !bytes.Equal(first.Manifest, wantManifest) {
		t.Fatal("manifest differs from golden file")
	}
}

func TestVendorNormalization(t *testing.T) {
	pack := unpackPack(t, buildFixture(t).PackGzip)
	vendors := pack["vendors"].([]any)
	if len(vendors) != 1 {
		t.Fatalf("Cisco and Cisco Systems should produce one vendor, got %d", len(vendors))
	}
	vendor := vendors[0].(map[string]any)
	if vendor["slug"] != "cisco" || vendor["name"] != "Cisco" {
		t.Fatalf("unexpected normalized vendor: %#v", vendor)
	}
	aliases := vendor["aliases"].([]any)
	if !containsString(aliases, "Cisco Systems") || !containsString(aliases, "Cisco Systems Inc.") {
		t.Fatalf("source manufacturer names should remain searchable aliases: %#v", aliases)
	}
}

func TestOverlayWinsAndImportedInterfacesAreSummarized(t *testing.T) {
	pack := unpackPack(t, buildFixture(t).PackGzip)
	models := pack["models"].([]any)
	var curated, imported map[string]any
	for _, raw := range models {
		model := raw.(map[string]any)
		switch model["slug"] {
		case "cisco/catalyst-9300":
			curated = model
		case "cisco/sg250":
			imported = model
		}
	}
	if curated == nil || curated["name"] != "Curated Catalyst 9300" || curated["form_factor"] != "Curated rack entry" {
		t.Fatalf("overlay did not override the imported model: %#v", curated)
	}
	if !containsString(curated["aliases"].([]any), "C9300-48P") {
		t.Fatalf("overlay should preserve the imported part number alias: %#v", curated["aliases"])
	}
	ports := imported["ports"].([]any)
	want := []any{
		map[string]any{"type": "RJ45", "speed": "1G", "count": float64(2)},
		map[string]any{"type": "SFP+", "speed": "10G", "count": float64(1)},
	}
	if !reflect.DeepEqual(ports, want) {
		t.Fatalf("imported interface summary: got %#v", ports)
	}
}

func TestGeneratedPackLoadsThroughCatalogService(t *testing.T) {
	app := apptest.New(t, nil)
	generated := buildFixture(t)
	service := catalog.NewWithPack(app.Pool, generated.PackGzip)
	version, err := service.LoadPack(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if version != "2026.11.1" {
		t.Fatalf("loaded version %q", version)
	}
	var count int
	if err := app.Pool.QueryRow(context.Background(), `SELECT count(*) FROM catalog_models WHERE source='pack'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 2 {
		t.Fatalf("expected both imported models, got %d", count)
	}
}

func containsString(values []any, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}
