// Package catalog is the device catalog: vendors, series, models and platforms that pickers, discovery and the inventory share.
// Pack entries come from the embedded pack and are shared by every organisation; local entries belong to one organisation.
package catalog

import (
	"bytes"
	"compress/gzip"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"regexp"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
)

//go:embed pack/data/catalog-pack.json*
var embeddedPacks embed.FS

// Kinds of catalog entry.
const (
	Vendors   = "vendors"
	Series    = "series"
	Models    = "models"
	Platforms = "platforms"
)

var table = map[string]string{Vendors: "catalog_vendors", Series: "catalog_series", Models: "catalog_models", Platforms: "catalog_platforms"}

// Categories a model can have.
var Categories = []string{"router", "switch", "firewall", "ap", "nas", "hypervisor", "server", "mini-pc", "ups", "printer", "iot", "other"}

// Ref points at a related entry.
type Ref struct {
	ID   string `json:"id"`
	Slug string `json:"slug"`
	Name string `json:"name"`
}

// Port is one line of a model's port summary.
type Port struct {
	Type  string `json:"type"`
	Speed string `json:"speed"`
	Count int    `json:"count"`
}

// Entry is any catalog entry; fields that do not apply to its kind are empty.
type Entry struct {
	ID          string   `json:"id"`
	Slug        string   `json:"slug"`
	Name        string   `json:"name"`
	Aliases     []string `json:"aliases"`
	Source      string   `json:"source"`
	PackVersion string   `json:"pack_version,omitempty"`
	NeedsReview bool     `json:"needs_review"`
	Retired     bool     `json:"retired"`
	Vendor      *Ref     `json:"vendor,omitempty"`
	Series      *Ref     `json:"series,omitempty"`
	Platform    *Ref     `json:"platform,omitempty"`

	Category          string   `json:"category,omitempty"`
	FormFactor        string   `json:"form_factor,omitempty"`
	Ports             []Port   `json:"ports,omitempty"`
	SysObjectIDPrefix []string `json:"sysobjectid_prefixes,omitempty"`
	LLDPStrings       []string `json:"lldp_strings,omitempty"`
	OUIHints          []string `json:"oui_hints,omitempty"`
	ImageRef          string   `json:"image_ref,omitempty"`
	SeriesCount       *int     `json:"series_count,omitempty"`
	ModelCount        *int     `json:"model_count,omitempty"`
	UsedCount         int      `json:"used_count"`
}

// Service reads and writes the catalog.
type Service struct {
	pool     *pgxpool.Pool
	audit    audit.Writer
	packData []byte
}

// New returns a Service.
func New(pool *pgxpool.Pool) *Service { return &Service{pool: pool} }

// NewWithPack returns a Service that loads the supplied JSON or gzip pack.
// It is useful for validating a generated pack before shipping it.
func NewWithPack(pool *pgxpool.Pool, data []byte) *Service {
	return &Service{pool: pool, packData: append([]byte(nil), data...)}
}

func (s *Service) orgID(ctx context.Context) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, `SELECT id::text FROM orgs ORDER BY created_at LIMIT 1`).Scan(&id)
	return id, err
}

type packFile struct {
	Version   string `json:"version"`
	Vendors   []pe   `json:"vendors"`
	Platforms []pe   `json:"platforms"`
	Series    []pe   `json:"series"`
	Models    []pe   `json:"models"`
}

type pe struct {
	Slug     string   `json:"slug"`
	Vendor   string   `json:"vendor"`
	Series   string   `json:"series"`
	Platform string   `json:"platform"`
	Name     string   `json:"name"`
	Aliases  []string `json:"aliases"`

	Category   string          `json:"category"`
	FormFactor string          `json:"form_factor"`
	Ports      json.RawMessage `json:"ports"`
	SysOIDs    []string        `json:"sysobjectid_prefixes"`
	LLDP       []string        `json:"lldp_strings"`
	OUI        []string        `json:"oui_hints"`
}

func nz(a []string) []string {
	if a == nil {
		return []string{}
	}
	return a
}

type col struct {
	name string
	val  any
}

const noOrg = "00000000-0000-0000-0000-000000000000"

// put inserts one entry. With upsert (the pack loader) an existing entry with the same slug is updated and keeps its id.
func put(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, kind, source string, org any, slug, name string, aliases []string, version string, upsert bool, extra []col) (string, error) {
	names := []string{"id", "source", "org_id", "slug", "name", "aliases", "pack_version", "name_norm", "aliases_norm", "search"}
	vals := []string{"$1", "$2", "$3", "$4", "$5", "$6", "$7", "nm_norm($5)",
		"(SELECT coalesce(array_agg(nm_norm(a)), '{}') FROM unnest($6::text[]) a)", "nm_norm($5 || ' ' || $4 || ' ' || array_to_string($6::text[], ' '))"}
	args := []any{uuid.Must(uuid.NewV7()), source, org, slug, name, nz(aliases), version}
	sets := []string{"name=EXCLUDED.name", "aliases=EXCLUDED.aliases", "pack_version=EXCLUDED.pack_version", "name_norm=EXCLUDED.name_norm", "aliases_norm=EXCLUDED.aliases_norm", "search=EXCLUDED.search", "retired_at=NULL"}
	for _, c := range extra {
		args = append(args, c.val)
		names = append(names, c.name)
		vals = append(vals, fmt.Sprintf("$%d", len(args)))
		sets = append(sets, c.name+"=EXCLUDED."+c.name)
	}
	sql := fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s)", table[kind], strings.Join(names, ","), strings.Join(vals, ","))
	if upsert {
		sql += fmt.Sprintf(" ON CONFLICT (source, coalesce(org_id, '%s'), slug) DO UPDATE SET %s", noOrg, strings.Join(sets, ","))
	}
	var id string
	err := q.QueryRow(ctx, sql+" RETURNING id::text", args...).Scan(&id)
	return id, err
}

// LoadPack inserts or updates the embedded pack. Pack rows keep their ids across updates because the slug is the join key.
// Local entries are never touched. It returns the pack version.
func (s *Service) LoadPack(ctx context.Context) (string, error) {
	data := s.packData
	if data == nil {
		var err error
		data, err = embeddedPackData()
		if err != nil {
			return "", err
		}
	}
	data, err := unpackPack(data)
	if err != nil {
		return "", fmt.Errorf("catalog: embedded pack cannot be decoded: %w", err)
	}
	var p packFile
	if err := json.Unmarshal(data, &p); err != nil {
		return "", fmt.Errorf("catalog: embedded pack is not valid: %w", err)
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	ids := map[string]string{} // kind/slug -> id
	ref := func(kind, slug string) any {
		if id, ok := ids[kind+"/"+slug]; ok {
			return id
		}
		return nil
	}
	for _, v := range p.Vendors {
		id, err := put(ctx, tx, Vendors, "pack", nil, v.Slug, v.Name, v.Aliases, p.Version, true, nil)
		if err != nil {
			return "", fmt.Errorf("vendor %s: %w", v.Slug, err)
		}
		ids[Vendors+"/"+v.Slug] = id
	}
	for _, v := range p.Platforms {
		id, err := put(ctx, tx, Platforms, "pack", nil, v.Slug, v.Name, v.Aliases, p.Version, true, []col{{"vendor_id", ref(Vendors, v.Vendor)}})
		if err != nil {
			return "", fmt.Errorf("platform %s: %w", v.Slug, err)
		}
		ids[Platforms+"/"+v.Slug] = id
	}
	for _, v := range p.Series {
		id, err := put(ctx, tx, Series, "pack", nil, v.Slug, v.Name, v.Aliases, p.Version, true, []col{{"vendor_id", ref(Vendors, v.Vendor)}})
		if err != nil {
			return "", fmt.Errorf("series %s: %w", v.Slug, err)
		}
		ids[Series+"/"+v.Slug] = id
	}
	for _, v := range p.Models {
		ports := v.Ports
		if len(ports) == 0 {
			ports = json.RawMessage("[]")
		}
		_, err := put(ctx, tx, Models, "pack", nil, v.Slug, v.Name, v.Aliases, p.Version, true, []col{
			{"vendor_id", ref(Vendors, v.Vendor)}, {"series_id", ref(Series, v.Series)}, {"default_platform_id", ref(Platforms, v.Platform)},
			{"category", v.Category}, {"form_factor", v.FormFactor}, {"ports", []byte(ports)},
			{"sysobjectid_prefixes", nz(v.SysOIDs)}, {"lldp_strings", nz(v.LLDP)}, {"oui_hints", nz(v.OUI)}})
		if err != nil {
			return "", fmt.Errorf("model %s: %w", v.Slug, err)
		}
	}
	return p.Version, tx.Commit(ctx)
}

func embeddedPackData() ([]byte, error) {
	for _, name := range []string{"pack/data/catalog-pack.json.gz", "pack/data/catalog-pack.json"} {
		data, err := embeddedPacks.ReadFile(name)
		if err == nil {
			return data, nil
		}
		if name == "pack/data/catalog-pack.json.gz" && !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
	}
	return nil, fmt.Errorf("catalog: embedded pack file is missing")
}

func unpackPack(data []byte) ([]byte, error) {
	if len(data) < 2 || data[0] != 0x1f || data[1] != 0x8b {
		return data, nil
	}
	r, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	decoded, readErr := io.ReadAll(r)
	closeErr := r.Close()
	if readErr != nil {
		return nil, readErr
	}
	if closeErr != nil {
		return nil, closeErr
	}
	return decoded, nil
}

var slugRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._+-]*(/[a-z0-9][a-z0-9._+-]*)*$`)

// Input creates a local entry. Vendor, Series and Platform are slugs of visible entries.
type Input struct {
	Name       string   `json:"name"`
	Slug       string   `json:"slug"` // optional; derived from the name, always prefixed local/
	Aliases    []string `json:"aliases"`
	Vendor     string   `json:"vendor"`
	Series     string   `json:"series"`
	Platform   string   `json:"platform"`
	Category   string   `json:"category"`
	FormFactor string   `json:"form_factor"`
	Ports      []Port   `json:"ports"`
	SysOIDs    []string `json:"sysobjectid_prefixes"`
	LLDP       []string `json:"lldp_strings"`
	OUI        []string `json:"oui_hints"`
}

func slugify(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	var b strings.Builder
	dash := false
	for _, r := range s {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '.' || r == '+' {
			b.WriteRune(r)
			dash = false
		} else if !dash && b.Len() > 0 {
			b.WriteByte('-')
			dash = true
		}
	}
	return strings.Trim(b.String(), "-")
}

func (s *Service) lookup(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, kind, slug, org string) (string, bool) {
	var id string
	err := q.QueryRow(ctx, fmt.Sprintf(`SELECT id::text FROM %s WHERE slug=$1 AND (source='pack' OR org_id=$2) AND retired_at IS NULL ORDER BY source DESC LIMIT 1`, table[kind]), slug, org).Scan(&id)
	return id, err == nil
}

// Create adds a local entry for the organisation.
func (s *Service) Create(ctx context.Context, p *identity.Principal, kind string, in Input) (*Entry, error) {
	if _, ok := table[kind]; !ok {
		return nil, apierr.NotFound
	}
	in.Name = strings.TrimSpace(in.Name)
	bad := &apierr.Validation{}
	if in.Name == "" || len(in.Name) > 120 {
		bad.Add("name", "required", "Enter a name of up to 120 characters.")
	}
	slug := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(in.Slug)), "local/")
	if slug == "" {
		slug = slugify(in.Name)
	}
	if slug == "" || !slugRe.MatchString(slug) {
		bad.Add("slug", "invalid", "Use lower-case letters, digits and - . + / only.")
	}
	org, err := s.orgID(ctx)
	if err != nil {
		return nil, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var extra []col
	need := func(field, k, slug string) any {
		if slug == "" {
			return nil
		}
		id, ok := s.lookup(ctx, tx, k, slug, org)
		if !ok {
			bad.Add(field, "unknown", "No visible "+k+" entry has the slug "+slug+".")
			return nil
		}
		return id
	}
	switch kind {
	case Series:
		v := need("vendor", Vendors, in.Vendor)
		if in.Vendor == "" {
			bad.Add("vendor", "required", "Choose the vendor.")
		}
		extra = []col{{"vendor_id", v}}
	case Platforms:
		extra = []col{{"vendor_id", need("vendor", Vendors, in.Vendor)}}
	case Models:
		v := need("vendor", Vendors, in.Vendor)
		if in.Vendor == "" {
			bad.Add("vendor", "required", "Choose the vendor.")
		}
		ok := false
		for _, c := range Categories {
			ok = ok || c == in.Category
		}
		if !ok {
			bad.Add("category", "invalid", fmt.Sprintf("Choose one of: %s.", strings.Join(Categories, ", ")))
		}
		ports, _ := json.Marshal(append([]Port{}, in.Ports...))
		extra = []col{{"vendor_id", v}, {"series_id", need("series", Series, in.Series)}, {"default_platform_id", need("platform", Platforms, in.Platform)},
			{"category", in.Category}, {"form_factor", in.FormFactor}, {"ports", ports},
			{"sysobjectid_prefixes", nz(in.SysOIDs)}, {"lldp_strings", nz(in.LLDP)}, {"oui_hints", nz(in.OUI)}}
	}
	if !bad.Empty() {
		return nil, bad
	}
	id, err := put(ctx, tx, kind, "local", org, "local/"+slug, in.Name, in.Aliases, "", false, extra)
	if err != nil {
		if strings.Contains(err.Error(), "SQLSTATE 23505") {
			return nil, apierr.Conflict("catalog_slug_taken", "That entry already exists", "Choose another name or slug.")
		}
		return nil, err
	}
	if _, err := tx.Exec(ctx, fmt.Sprintf(`UPDATE %s SET needs_review = true WHERE id=$1`, table[kind]), id); err != nil {
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "catalog." + strings.TrimSuffix(kind, "s") + ".created", TargetType: "catalog", TargetID: id, TargetName: in.Name}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.Get(ctx, kind, id)
}

// Retire hides an entry from pickers (nodes that use it still show it); restore brings it back. Only local entries can change.
func (s *Service) Retire(ctx context.Context, p *identity.Principal, kind, id string, retire bool) (*Entry, error) {
	if _, ok := table[kind]; !ok {
		return nil, apierr.NotFound
	}
	uid, err := uuid.Parse(id)
	if err != nil {
		return nil, apierr.NotFound
	}
	org, err := s.orgID(ctx)
	if err != nil {
		return nil, err
	}
	var source, name string
	if err := s.pool.QueryRow(ctx, fmt.Sprintf(`SELECT source, name FROM %s WHERE id=$1 AND (source='pack' OR org_id=$2)`, table[kind]), uid, org).Scan(&source, &name); err != nil {
		return nil, apierr.NotFound
	}
	if source == "pack" {
		return nil, apierr.Conflict("catalog_pack_entry", "Pack entries cannot be changed", "Add a local entry instead; the pack is updated with each release.")
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	set := "NULL"
	action := "restored"
	if retire {
		set, action = "now()", "retired"
	}
	if _, err := tx.Exec(ctx, fmt.Sprintf(`UPDATE %s SET retired_at = %s WHERE id=$1`, table[kind], set), uid); err != nil {
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "catalog." + strings.TrimSuffix(kind, "s") + "." + action, TargetType: "catalog", TargetID: id, TargetName: name}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.Get(ctx, kind, id)
}

// PackInfo describes the pack this server loads: its version, where it comes from and how many entries it holds.
type PackInfo struct {
	Version string         `json:"version"`
	Source  string         `json:"source"` // embedded: shipped inside the binary
	Counts  map[string]int `json:"counts"`
	Local   map[string]int `json:"local_counts"`
}

// Pack reports the loaded pack and how many local entries the organisation added on top of it.
func (s *Service) Pack(ctx context.Context) (*PackInfo, error) {
	data := s.packData
	if data == nil {
		var err error
		if data, err = embeddedPackData(); err != nil {
			return nil, err
		}
	}
	data, err := unpackPack(data)
	if err != nil {
		return nil, err
	}
	var p packFile
	if err := json.Unmarshal(data, &p); err != nil {
		return nil, err
	}
	info := &PackInfo{Version: p.Version, Source: "embedded", Local: map[string]int{},
		Counts: map[string]int{Vendors: len(p.Vendors), Series: len(p.Series), Models: len(p.Models), Platforms: len(p.Platforms)}}
	org, err := s.orgID(ctx)
	if err != nil {
		return nil, err
	}
	for kind, tbl := range table {
		var n int
		if err := s.pool.QueryRow(ctx, fmt.Sprintf(`SELECT count(*) FROM %s WHERE source='local' AND org_id=$1`, tbl), org).Scan(&n); err != nil {
			return nil, err
		}
		info.Local[kind] = n
	}
	return info, nil
}
