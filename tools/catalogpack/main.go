// Command catalogpack builds a deterministic device catalog pack from a local
// NetBox device-type-library checkout and repository overlays.
package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"go.yaml.in/yaml/v3"
)

var versionPattern = regexp.MustCompile(`^[0-9]{4}\.[0-9]{2}\.[0-9]+$`)
var packSlugPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._+-]*(/[a-z0-9][a-z0-9._+-]*)*$`)
var numericRatePattern = regexp.MustCompile(`^([0-9]+(?:\.[0-9]+)?)([kmgt]?)`)

type port struct {
	Type  string `json:"type" yaml:"type"`
	Speed string `json:"speed" yaml:"speed"`
	Count int    `json:"count" yaml:"count"`
}

type entry struct {
	Slug       string   `json:"slug" yaml:"slug"`
	Vendor     string   `json:"vendor,omitempty" yaml:"vendor,omitempty"`
	Series     string   `json:"series,omitempty" yaml:"series,omitempty"`
	Platform   string   `json:"platform,omitempty" yaml:"platform,omitempty"`
	Name       string   `json:"name" yaml:"name"`
	Aliases    []string `json:"aliases" yaml:"aliases"`
	Category   string   `json:"category,omitempty" yaml:"category,omitempty"`
	FormFactor string   `json:"form_factor,omitempty" yaml:"form_factor,omitempty"`
	Ports      []port   `json:"ports,omitempty" yaml:"ports,omitempty"`
	SysOIDs    []string `json:"sysobjectid_prefixes,omitempty" yaml:"sysobjectid_prefixes,omitempty"`
	LLDP       []string `json:"lldp_strings,omitempty" yaml:"lldp_strings,omitempty"`
	OUI        []string `json:"oui_hints,omitempty" yaml:"oui_hints,omitempty"`
}

type pack struct {
	Version   string  `json:"version"`
	Vendors   []entry `json:"vendors"`
	Platforms []entry `json:"platforms"`
	Series    []entry `json:"series"`
	Models    []entry `json:"models"`
}

type overlayFile struct {
	Vendors   []entry `yaml:"vendors"`
	Platforms []entry `yaml:"platforms"`
	Series    []entry `yaml:"series"`
	Models    []entry `yaml:"models"`
}

type deviceType struct {
	Manufacturer string            `yaml:"manufacturer"`
	Model        string            `yaml:"model"`
	Slug         string            `yaml:"slug"`
	PartNumber   string            `yaml:"part_number"`
	UHeight      any               `yaml:"u_height"`
	Interfaces   []deviceInterface `yaml:"interfaces"`
}

type deviceInterface struct {
	Type    string `yaml:"type"`
	Speed   any    `yaml:"speed"`
	POEMode string `yaml:"poe_mode"`
	POEType string `yaml:"poe_type"`
}

type buildOptions struct {
	SourceDir     string
	OverlayDir    string
	Version       string
	SourceCommit  string
	OverlayCommit string
}

type buildOutput struct {
	PackName string
	PackGzip []byte
	Manifest []byte
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "catalogpack:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	fs := flag.NewFlagSet("catalogpack", flag.ContinueOnError)
	sourceDir := fs.String("source", "", "local NetBox device-type-library checkout (required)")
	overlayDir := fs.String("overlay", "catalog/overlay", "directory containing curated YAML overlays")
	outDir := fs.String("out", "internal/catalog/pack/data", "directory for the versioned pack and manifest")
	version := fs.String("version", "", "pack version in yyyy.mm.n form (required)")
	sourceCommit := fs.String("source-commit", "", "expected pinned source commit; defaults to git HEAD in -source")
	overlayCommit := fs.String("overlay-commit", "", "expected overlay repository commit; defaults to git HEAD containing -overlay")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *sourceDir == "" {
		return errors.New("-source is required")
	}
	if !versionPattern.MatchString(*version) {
		return errors.New("-version must use yyyy.mm.n, for example 2026.11.1")
	}
	actualSourceCommit, err := gitCommit(*sourceDir)
	if err != nil {
		return fmt.Errorf("read source commit from local checkout: %w", err)
	}
	if *sourceCommit != "" && *sourceCommit != actualSourceCommit {
		return fmt.Errorf("source checkout is at %s, not requested commit %s", actualSourceCommit, *sourceCommit)
	}
	*sourceCommit = actualSourceCommit
	actualOverlayCommit, err := gitCommit(*overlayDir)
	if err != nil {
		return fmt.Errorf("read overlay repository commit: %w", err)
	}
	if *overlayCommit != "" && *overlayCommit != actualOverlayCommit {
		return fmt.Errorf("overlay repository is at %s, not requested commit %s", actualOverlayCommit, *overlayCommit)
	}
	*overlayCommit = actualOverlayCommit

	result, err := buildPack(buildOptions{
		SourceDir: *sourceDir, OverlayDir: *overlayDir, Version: *version,
		SourceCommit: *sourceCommit, OverlayCommit: *overlayCommit,
	})
	if err != nil {
		return err
	}
	if err := os.MkdirAll(*outDir, 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(*outDir, result.PackName), result.PackGzip, 0o644); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(*outDir, "manifest.json"), result.Manifest, 0o644); err != nil {
		return err
	}
	fmt.Printf("wrote %s and manifest.json\n", filepath.Join(*outDir, result.PackName))
	return nil
}

func gitCommit(dir string) (string, error) {
	out, err := exec.Command("git", "-C", dir, "rev-parse", "HEAD").Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

func buildPack(opts buildOptions) (buildOutput, error) {
	if !versionPattern.MatchString(opts.Version) {
		return buildOutput{}, fmt.Errorf("invalid pack version %q", opts.Version)
	}
	if opts.SourceCommit == "" || opts.OverlayCommit == "" {
		return buildOutput{}, errors.New("source and overlay commits are required")
	}
	vendors := map[string]entry{}
	models := map[string]entry{}
	if err := importDeviceTypes(opts.SourceDir, vendors, models); err != nil {
		return buildOutput{}, err
	}
	platforms := map[string]entry{}
	series := map[string]entry{}
	if err := applyOverlays(opts.OverlayDir, vendors, platforms, series, models); err != nil {
		return buildOutput{}, err
	}
	if err := validateReferences(vendors, platforms, series, models); err != nil {
		return buildOutput{}, err
	}

	p := pack{Version: opts.Version}
	p.Vendors = sortedEntries(vendors)
	p.Platforms = sortedEntries(platforms)
	p.Series = sortedEntries(series)
	p.Models = sortedEntries(models)
	packData, err := marshalCanonical(map[string]any{
		"version":   p.Version,
		"vendors":   entryValues("vendors", p.Vendors),
		"platforms": entryValues("platforms", p.Platforms),
		"series":    entryValues("series", p.Series),
		"models":    entryValues("models", p.Models),
	})
	if err != nil {
		return buildOutput{}, err
	}
	compressed, err := deterministicGzip(packData)
	if err != nil {
		return buildOutput{}, err
	}
	packName := "catalog-pack-" + opts.Version + ".json.gz"
	checksum := sha256.Sum256(compressed)
	counts := map[string]int{
		"vendors": len(p.Vendors), "platforms": len(p.Platforms),
		"series": len(p.Series), "models": len(p.Models),
	}
	manifest, err := marshalCanonical(map[string]any{
		"version":       opts.Version,
		"pack_file":     packName,
		"source_commit": opts.SourceCommit,
		"source_commits": map[string]string{
			"netbox-community/devicetype-library": opts.SourceCommit,
			"network-management/catalog-overlay":  opts.OverlayCommit,
		},
		"counts": counts,
		"sha256": hex.EncodeToString(checksum[:]),
		"licenses": []map[string]string{
			{"source": "netbox-community/devicetype-library", "license": "CC0-1.0"},
			{"source": "network-management/catalog/overlay", "license": "All rights reserved; no licence is granted until the owner decides otherwise."},
		},
	})
	if err != nil {
		return buildOutput{}, err
	}
	return buildOutput{PackName: packName, PackGzip: compressed, Manifest: manifest}, nil
}

func importDeviceTypes(sourceDir string, vendors, models map[string]entry) error {
	root := filepath.Join(sourceDir, "device-types")
	if info, err := os.Stat(sourceDir); err == nil && info.IsDir() && filepath.Base(filepath.Clean(sourceDir)) == "device-types" {
		root = sourceDir
	}
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("device-type directory %q is unavailable", root)
	}
	var files []string
	err = filepath.WalkDir(root, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if !d.IsDir() {
			ext := strings.ToLower(filepath.Ext(path))
			if ext == ".yaml" || ext == ".yml" {
				files = append(files, path)
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	sort.Strings(files)
	for _, path := range files {
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		var d deviceType
		if err := yaml.Unmarshal(raw, &d); err != nil {
			return fmt.Errorf("parse %s: %w", path, err)
		}
		d.Manufacturer = strings.TrimSpace(d.Manufacturer)
		d.Model = strings.TrimSpace(d.Model)
		if d.Manufacturer == "" || d.Model == "" {
			return fmt.Errorf("%s: manufacturer and model are required", path)
		}
		v := ensureImportedVendor(vendors, d.Manufacturer)
		slugPart := slugify(d.Slug)
		if slugPart == "" {
			slugPart = slugify(d.Model)
		}
		if slugPart == "" {
			return fmt.Errorf("%s: model slug could not be derived", path)
		}
		modelSlug := v.Slug + "/" + slugPart
		if _, ok := models[modelSlug]; ok {
			return fmt.Errorf("%s: duplicate model slug %q", path, modelSlug)
		}
		aliases := []string{}
		if pn := strings.TrimSpace(d.PartNumber); pn != "" {
			aliases = append(aliases, pn)
		}
		models[modelSlug] = entry{
			Slug: modelSlug, Vendor: v.Slug, Name: d.Model, Aliases: sortedUnique(aliases),
			Category: "other", FormFactor: rackHeight(d.UHeight), Ports: summarizeInterfaces(d.Interfaces),
			SysOIDs: []string{}, LLDP: []string{}, OUI: []string{},
		}
	}
	return nil
}

type vendorIdentity struct {
	name string
	slug string
}

var vendorAliases = func() map[string]vendorIdentity {
	groups := []struct {
		name, slug string
		aliases    []string
	}{
		{"Cisco", "cisco", []string{"Cisco", "Cisco Systems", "Cisco Systems, Inc.", "Cisco Systems Inc"}},
		{"DrayTek", "draytek", []string{"DrayTek", "Draytek", "Dray Tek", "DrayTek Corp."}},
		{"Cambium Networks", "cambium", []string{"Cambium Networks", "Cambium", "cnMatrix"}},
		{"Synology", "synology", []string{"Synology", "Synology Inc."}},
		{"iXsystems", "ixsystems", []string{"iXsystems", "iX Systems", "TrueNAS"}},
		{"AOOSTAR", "aoostar", []string{"AOOSTAR", "Aoostar"}},
		{"Raspberry Pi", "raspberry-pi", []string{"Raspberry Pi", "Raspberry Pi Foundation", "Raspberry Pi Trading"}},
		{"APC", "apc", []string{"APC", "American Power Conversion", "Schneider Electric APC"}},
		{"HP", "hp", []string{"HP", "HP Inc.", "Hewlett-Packard", "Hewlett Packard"}},
		{"HPE", "hpe", []string{"HPE", "Hewlett Packard Enterprise", "Aruba Networks"}},
		{"VMware", "vmware", []string{"VMware", "VMware, Inc.", "Broadcom VMware"}},
		{"Microsoft", "microsoft", []string{"Microsoft", "Microsoft Corporation"}},
		{"Generic", "generic", []string{"Generic", "Unknown", "Other"}},
	}
	out := map[string]vendorIdentity{}
	for _, g := range groups {
		id := vendorIdentity{name: g.name, slug: g.slug}
		for _, alias := range g.aliases {
			out[normalizeName(alias)] = id
		}
	}
	return out
}()

func normalizeName(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(s)) {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func vendorFor(name, preferredSlug string) vendorIdentity {
	if id, ok := vendorAliases[normalizeName(name)]; ok {
		return id
	}
	if preferredSlug == "" {
		preferredSlug = slugify(name)
	}
	return vendorIdentity{name: strings.TrimSpace(name), slug: slugify(preferredSlug)}
}

func ensureImportedVendor(vendors map[string]entry, name string) entry {
	id := vendorFor(name, "")
	v, ok := vendors[id.slug]
	if !ok {
		v = entry{Slug: id.slug, Name: id.name, Aliases: []string{}}
	}
	if normalizeName(name) != normalizeName(id.name) {
		v.Aliases = append(v.Aliases, name)
	}
	v.Aliases = sortedUnique(v.Aliases)
	vendors[id.slug] = v
	return v
}

func applyOverlays(dir string, vendors, platforms, series, models map[string]entry) error {
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return fmt.Errorf("overlay directory %q is unavailable", dir)
	}
	var files []string
	err = filepath.WalkDir(dir, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if !d.IsDir() {
			ext := strings.ToLower(filepath.Ext(path))
			if ext == ".yaml" || ext == ".yml" {
				files = append(files, path)
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	sort.Strings(files)
	seen := map[string]bool{}
	for _, path := range files {
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		var ov overlayFile
		if err := yaml.Unmarshal(raw, &ov); err != nil {
			return fmt.Errorf("parse overlay %s: %w", path, err)
		}
		if err := mergeOverlayEntries("vendors", path, ov.Vendors, vendors, seen); err != nil {
			return err
		}
		if err := mergeOverlayEntries("platforms", path, ov.Platforms, platforms, seen); err != nil {
			return err
		}
		if err := mergeOverlayEntries("series", path, ov.Series, series, seen); err != nil {
			return err
		}
		if err := mergeOverlayEntries("models", path, ov.Models, models, seen); err != nil {
			return err
		}
	}
	return nil
}

func mergeOverlayEntries(kind, path string, inputs []entry, dest map[string]entry, seen map[string]bool) error {
	for _, overlay := range inputs {
		overlay.Slug = strings.TrimSpace(overlay.Slug)
		overlay.Name = strings.TrimSpace(overlay.Name)
		if overlay.Slug == "" || overlay.Name == "" || !packSlugPattern.MatchString(overlay.Slug) {
			return fmt.Errorf("%s: each %s entry needs a valid slug and name", path, kind)
		}
		key := overlay.Slug
		if kind == "vendors" {
			id := vendorFor(overlay.Name, overlay.Slug)
			if normalizeName(overlay.Name) != normalizeName(id.name) {
				overlay.Aliases = append(overlay.Aliases, overlay.Name)
			}
			key, overlay.Slug, overlay.Name = id.slug, id.slug, id.name
		}
		seenKey := kind + "/" + key
		if seen[seenKey] {
			return fmt.Errorf("%s: duplicate overlay %s slug %q", path, kind, key)
		}
		seen[seenKey] = true
		overlay.Aliases = sortedUnique(overlay.Aliases)
		if current, ok := dest[key]; ok {
			dest[key] = mergeEntry(current, overlay)
		} else {
			dest[key] = overlay
		}
	}
	return nil
}

func mergeEntry(base, overlay entry) entry {
	base.Slug = overlay.Slug
	if overlay.Name != "" {
		base.Name = overlay.Name
	}
	base.Aliases = sortedUnique(append(base.Aliases, overlay.Aliases...))
	if overlay.Vendor != "" {
		base.Vendor = overlay.Vendor
	}
	if overlay.Series != "" {
		base.Series = overlay.Series
	}
	if overlay.Platform != "" {
		base.Platform = overlay.Platform
	}
	if overlay.Category != "" {
		base.Category = overlay.Category
	}
	if overlay.FormFactor != "" {
		base.FormFactor = overlay.FormFactor
	}
	if overlay.Ports != nil {
		base.Ports = overlay.Ports
	}
	if overlay.SysOIDs != nil {
		base.SysOIDs = overlay.SysOIDs
	}
	if overlay.LLDP != nil {
		base.LLDP = overlay.LLDP
	}
	if overlay.OUI != nil {
		base.OUI = overlay.OUI
	}
	return base
}

func validateReferences(vendors, platforms, series, models map[string]entry) error {
	for slug, p := range platforms {
		if p.Vendor != "" {
			if _, ok := vendors[p.Vendor]; !ok {
				return fmt.Errorf("platform %s references unknown vendor %q", slug, p.Vendor)
			}
		}
	}
	for slug, s := range series {
		if s.Vendor == "" {
			return fmt.Errorf("series %s must reference a vendor", slug)
		}
		if _, ok := vendors[s.Vendor]; !ok {
			return fmt.Errorf("series %s references unknown vendor %q", slug, s.Vendor)
		}
	}
	for slug, m := range models {
		if m.Vendor != "" {
			if _, ok := vendors[m.Vendor]; !ok {
				return fmt.Errorf("model %s references unknown vendor %q", slug, m.Vendor)
			}
		}
		if m.Series != "" {
			if _, ok := series[m.Series]; !ok {
				return fmt.Errorf("model %s references unknown series %q", slug, m.Series)
			}
		}
		if m.Platform != "" {
			if _, ok := platforms[m.Platform]; !ok {
				return fmt.Errorf("model %s references unknown platform %q", slug, m.Platform)
			}
		}
	}
	return nil
}

func sortedEntries(items map[string]entry) []entry {
	out := make([]entry, 0, len(items))
	for _, item := range items {
		item.Aliases = sortedUnique(item.Aliases)
		item.Ports = sortedPorts(item.Ports)
		item.SysOIDs = sortedUnique(item.SysOIDs)
		item.LLDP = sortedUnique(item.LLDP)
		item.OUI = sortedUnique(item.OUI)
		out = append(out, item)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Slug < out[j].Slug })
	return out
}

func entryValues(kind string, entries []entry) []map[string]any {
	out := make([]map[string]any, 0, len(entries))
	for _, e := range entries {
		value := map[string]any{"slug": e.Slug, "name": e.Name, "aliases": nonNilStrings(e.Aliases)}
		if e.Vendor != "" {
			value["vendor"] = e.Vendor
		}
		if e.Series != "" {
			value["series"] = e.Series
		}
		if e.Platform != "" {
			value["platform"] = e.Platform
		}
		if kind == "models" {
			value["category"] = e.Category
			value["form_factor"] = e.FormFactor
			value["ports"] = nonNilPorts(e.Ports)
			value["sysobjectid_prefixes"] = nonNilStrings(e.SysOIDs)
			value["lldp_strings"] = nonNilStrings(e.LLDP)
			value["oui_hints"] = nonNilStrings(e.OUI)
		}
		out = append(out, value)
	}
	return out
}

func nonNilStrings(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

func nonNilPorts(v []port) []port {
	if v == nil {
		return []port{}
	}
	return v
}

func sortedUnique(values []string) []string {
	seen := map[string]string{}
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value != "" {
			key := normalizeName(value)
			if key == "" {
				key = strings.ToLower(value)
			}
			if _, ok := seen[key]; !ok {
				seen[key] = value
			}
		}
	}
	out := make([]string, 0, len(seen))
	for _, value := range seen {
		out = append(out, value)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := strings.ToLower(out[i]), strings.ToLower(out[j])
		if a == b {
			return out[i] < out[j]
		}
		return a < b
	})
	return out
}

func sortedPorts(values []port) []port {
	groups := map[string]port{}
	for _, p := range values {
		if p.Count <= 0 || strings.TrimSpace(p.Type) == "" {
			continue
		}
		key := strings.ToLower(p.Type) + "\x00" + strings.ToLower(p.Speed)
		groups[key] = p
	}
	out := make([]port, 0, len(groups))
	for _, p := range groups {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Type == out[j].Type {
			return out[i].Speed < out[j].Speed
		}
		return out[i].Type < out[j].Type
	})
	return out
}

func summarizeInterfaces(interfaces []deviceInterface) []port {
	type summary struct {
		typ, speed string
		count      int
	}
	groups := map[string]summary{}
	for _, iface := range interfaces {
		typ := interfaceName(iface.Type)
		if typ == "" {
			typ = "Other"
		}
		if (strings.EqualFold(iface.POEMode, "pse") || strings.TrimSpace(iface.POEType) != "") && typ == "RJ45" {
			typ = "RJ45 PoE"
		}
		speed := explicitSpeed(iface.Speed)
		if speed == "" {
			speed = speedFromType(iface.Type)
		}
		key := strings.ToLower(typ) + "\x00" + strings.ToLower(speed)
		g := groups[key]
		g.typ, g.speed = typ, speed
		g.count++
		groups[key] = g
	}
	out := make([]port, 0, len(groups))
	for _, g := range groups {
		out = append(out, port{Type: g.typ, Speed: g.speed, Count: g.count})
	}
	return sortedPorts(out)
}

func interfaceName(raw string) string {
	t := strings.ToLower(strings.TrimSpace(raw))
	switch {
	case strings.Contains(t, "qsfp28"):
		return "QSFP28"
	case strings.Contains(t, "qsfpp") || strings.Contains(t, "qsfp+"):
		return "QSFP+"
	case strings.Contains(t, "qsfp"):
		return "QSFP"
	case strings.Contains(t, "sfp28"):
		return "SFP28"
	case strings.Contains(t, "sfpp") || strings.Contains(t, "sfp+"):
		return "SFP+"
	case strings.Contains(t, "sfp"):
		return "SFP"
	case strings.Contains(t, "gbic"):
		return "GBIC"
	case strings.Contains(t, "xfp"):
		return "XFP"
	case strings.Contains(t, "base-t") || strings.Contains(t, "base-tx"):
		return "RJ45"
	case strings.Contains(t, "cx4"):
		return "CX4"
	case strings.Contains(t, "wifi") || strings.Contains(t, "wireless"):
		return "Wireless"
	case strings.Contains(t, "virtual"):
		return "Virtual"
	case strings.Contains(t, "lag"):
		return "LAG"
	case t == "":
		return ""
	default:
		return raw
	}
}

func speedFromType(raw string) string {
	t := strings.ToLower(strings.TrimSpace(raw))
	i := strings.Index(t, "base")
	if i < 1 {
		return ""
	}
	prefix := t[:i]
	unit := byte(0)
	if last := prefix[len(prefix)-1]; last == 'k' || last == 'm' || last == 'g' || last == 't' {
		unit = last
		prefix = prefix[:len(prefix)-1]
	}
	rate, err := strconv.ParseFloat(prefix, 64)
	if err != nil || rate <= 0 {
		return ""
	}
	switch unit {
	case 'k':
		return formatRate(rate/1_000_000, "M")
	case 'm':
		return formatRate(rate, "M")
	case 'g':
		return formatRate(rate, "G")
	case 't':
		return formatRate(rate, "T")
	default:
		if rate >= 1000 {
			return formatRate(rate/1000, "G")
		}
		return formatRate(rate, "M")
	}
}

func explicitSpeed(value any) string {
	if value == nil {
		return ""
	}
	if s, ok := value.(string); ok {
		s = strings.TrimSpace(s)
		match := numericRatePattern.FindStringSubmatch(strings.ToLower(s))
		if len(match) != 3 {
			return s
		}
		rate, err := strconv.ParseFloat(match[1], 64)
		if err != nil {
			return s
		}
		unit := strings.ToUpper(match[2])
		if unit == "K" {
			return formatRate(rate/1000, "M")
		}
		if unit == "T" {
			return formatRate(rate*1000, "G")
		}
		return formatRate(rate, unit)
	}
	var rate float64
	switch n := value.(type) {
	case int:
		rate = float64(n)
	case int64:
		rate = float64(n)
	case uint64:
		rate = float64(n)
	case float64:
		rate = n
	default:
		return ""
	}
	if rate <= 0 {
		return ""
	}
	// NetBox stores interface speed in kbit/s.
	if rate >= 1_000_000 {
		return formatRate(rate/1_000_000, "G")
	}
	return formatRate(rate/1000, "M")
}

func formatRate(rate float64, unit string) string {
	value := strconv.FormatFloat(rate, 'f', -1, 64)
	return value + unit
}

func rackHeight(value any) string {
	var height float64
	switch n := value.(type) {
	case int:
		height = float64(n)
	case int64:
		height = float64(n)
	case float64:
		height = n
	case string:
		raw := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(n), "U"))
		parsed, err := strconv.ParseFloat(raw, 64)
		if err != nil {
			return ""
		}
		height = parsed
	}
	if height <= 0 {
		return ""
	}
	return strconv.FormatFloat(height, 'f', -1, 64) + "U rack"
}

func slugify(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	var b strings.Builder
	separator := false
	for _, r := range s {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '.' || r == '+' || r == '_' {
			b.WriteRune(r)
			separator = false
		} else if !separator && b.Len() > 0 {
			b.WriteByte('-')
			separator = true
		}
	}
	return strings.Trim(b.String(), "-._+")
}

func marshalCanonical(value any) ([]byte, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var canonical any
	if err := dec.Decode(&canonical); err != nil {
		return nil, err
	}
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(canonical); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(out.Bytes(), []byte("\n")), nil
}

func deterministicGzip(raw []byte) ([]byte, error) {
	var out bytes.Buffer
	w, err := gzip.NewWriterLevel(&out, gzip.BestCompression)
	if err != nil {
		return nil, err
	}
	w.Header.ModTime = time.Unix(0, 0).UTC()
	w.Header.OS = 255
	w.Header.Name = ""
	w.Header.Comment = ""
	if _, err := w.Write(raw); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}
