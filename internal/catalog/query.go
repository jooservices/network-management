package catalog

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"

	"github.com/jooservices/network-management/internal/platform/apierr"
)

// Query filters a list. Q matches names and aliases ignoring case and accents.
type Query struct {
	Q              string
	Vendor, Series string // slugs
	Category       string
	Source         string // pack | local
	NeedsReview    bool
	Used           bool // used by at least one node
	IncludeRetired bool
	Offset, Limit  int
}

const nodeVendor = `(nm_norm(n.vendor) = v.name_norm OR nm_norm(n.vendor) = ANY(v.aliases_norm))`

// shape of each kind: the FROM clause and the columns after the common ones.
var shape = map[string]struct{ from, refs, extra string }{
	Vendors: {
		from: `catalog_vendors t`,
		refs: `NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text`,
		extra: `'', '', '[]'::jsonb, '{}'::text[], '{}'::text[], '{}'::text[], '',
			(SELECT count(*)::int FROM catalog_series x WHERE x.vendor_id = t.id AND x.retired_at IS NULL),
			(SELECT count(*)::int FROM catalog_models x WHERE x.vendor_id = t.id AND x.retired_at IS NULL),
			(SELECT count(*)::int FROM nodes n WHERE n.archived_at IS NULL AND (nm_norm(n.vendor) = t.name_norm OR nm_norm(n.vendor) = ANY(t.aliases_norm)))`,
	},
	Series: {
		from: `catalog_series t JOIN catalog_vendors v ON v.id = t.vendor_id`,
		refs: `v.id::text, v.slug, v.name, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text`,
		extra: `'', '', '[]'::jsonb, '{}'::text[], '{}'::text[], '{}'::text[], '', NULL::int,
			(SELECT count(*)::int FROM catalog_models x WHERE x.series_id = t.id AND x.retired_at IS NULL),
			(SELECT count(*)::int FROM nodes n JOIN catalog_models m ON m.series_id = t.id AND (nm_norm(n.model) = m.name_norm OR nm_norm(n.model) = ANY(m.aliases_norm)) WHERE n.archived_at IS NULL AND ` + nodeVendor + `)`,
	},
	Models: {
		from: `catalog_models t JOIN catalog_vendors v ON v.id = t.vendor_id LEFT JOIN catalog_series s ON s.id = t.series_id LEFT JOIN catalog_platforms pl ON pl.id = t.default_platform_id`,
		refs: `v.id::text, v.slug, v.name, s.id::text, s.slug, s.name, pl.id::text, pl.slug, pl.name`,
		extra: `t.category, t.form_factor, t.ports, t.sysobjectid_prefixes, t.lldp_strings, t.oui_hints, t.image_ref, NULL::int, NULL::int,
			(SELECT count(*)::int FROM nodes n WHERE n.archived_at IS NULL AND (nm_norm(n.model) = t.name_norm OR nm_norm(n.model) = ANY(t.aliases_norm)) AND ` + nodeVendor + `)`,
	},
	Platforms: {
		from: `catalog_platforms t LEFT JOIN catalog_vendors v ON v.id = t.vendor_id`,
		refs: `v.id::text, v.slug, v.name, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text`,
		extra: `'', '', '[]'::jsonb, '{}'::text[], '{}'::text[], '{}'::text[], '', NULL::int, NULL::int,
			(SELECT count(*)::int FROM nodes n WHERE n.archived_at IS NULL AND (nm_norm(n.platform) = t.name_norm OR nm_norm(n.platform) = ANY(t.aliases_norm)))`,
	},
}

func ref(id, slug, name *string) *Ref {
	if id == nil {
		return nil
	}
	return &Ref{ID: *id, Slug: *slug, Name: *name}
}

const common = `t.id::text, t.slug, t.name, t.aliases, t.source, t.pack_version, t.needs_review, t.retired_at IS NOT NULL`

func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

type scanner interface{ Scan(...any) error }

func scan(r scanner, tail ...any) (*Entry, error) {
	var e Entry
	var vi, vs, vn, si, ss, sn, pi, ps, pn *string
	var ports []byte
	dest := []any{&e.ID, &e.Slug, &e.Name, &e.Aliases, &e.Source, &e.PackVersion, &e.NeedsReview, &e.Retired,
		&vi, &vs, &vn, &si, &ss, &sn, &pi, &ps, &pn,
		&e.Category, &e.FormFactor, &ports, &e.SysObjectIDPrefix, &e.LLDPStrings, &e.OUIHints, &e.ImageRef, &e.SeriesCount, &e.ModelCount, &e.UsedCount}
	if err := r.Scan(append(dest, tail...)...); err != nil {
		return nil, err
	}
	e.Vendor, e.Series, e.Platform = ref(vi, vs, vn), ref(si, ss, sn), ref(pi, ps, pn)
	_ = json.Unmarshal(ports, &e.Ports)
	return &e, nil
}

// List returns visible entries of a kind, best match first, and the total number that match.
func (s *Service) List(ctx context.Context, kind string, q Query) ([]*Entry, int, error) {
	sh, ok := shape[kind]
	if !ok {
		return nil, 0, apierr.NotFound
	}
	org, err := s.orgID(ctx)
	if err != nil {
		return nil, 0, err
	}
	args := []any{org}
	arg := func(v any) string { args = append(args, v); return fmt.Sprintf("$%d", len(args)) }
	where := []string{"(t.source = 'pack' OR t.org_id = $1)"}
	if !q.IncludeRetired {
		where = append(where, "t.retired_at IS NULL")
	}
	if q.Source == "pack" || q.Source == "local" {
		where = append(where, "t.source = "+arg(q.Source))
	}
	if q.NeedsReview {
		where = append(where, "t.needs_review")
	}
	if q.Vendor != "" && kind != Vendors {
		where = append(where, "v.slug = "+arg(q.Vendor))
	}
	if q.Series != "" && kind == Models {
		where = append(where, "s.slug = "+arg(q.Series))
	}
	if q.Category != "" && kind == Models {
		where = append(where, "t.category = "+arg(q.Category))
	}
	rank, sim := "0", "0::real"
	order := "name_norm_"
	if nq := strings.TrimSpace(q.Q); nq != "" {
		p := arg(nq)
		like := arg(escapeLike(nq))
		where = append(where, fmt.Sprintf("(t.search LIKE '%%' || nm_norm(%s) || '%%' ESCAPE '\\' OR t.search %% nm_norm(%s))", like, p))
		rank = fmt.Sprintf(`CASE WHEN t.slug = nm_norm(%[1]s) OR t.name_norm = nm_norm(%[1]s) THEN 0
			WHEN t.name_norm LIKE nm_norm(%[2]s) || '%%' ESCAPE '\' THEN 1
			WHEN EXISTS (SELECT 1 FROM unnest(t.aliases_norm) a WHERE a = nm_norm(%[1]s) OR a LIKE nm_norm(%[2]s) || '%%' ESCAPE '\') THEN 2
			WHEN t.search LIKE '%%' || nm_norm(%[2]s) || '%%' ESCAPE '\' THEN 3 ELSE 4 END`, p, like)
		sim = fmt.Sprintf("similarity(t.search, nm_norm(%s))", p)
		order = "rank_, sim_ DESC, used_count DESC, name_norm_"
	}
	inner := fmt.Sprintf(`SELECT %s, %s, %s AS used_count, %s AS rank_, %s AS sim_, t.name_norm AS name_norm_ FROM %s WHERE %s`, common, sh.refs, sh.extra, rank, sim, sh.from, strings.Join(where, " AND "))
	filter := ""
	if q.Used {
		filter = "WHERE used_count > 0"
	}
	var total int
	if err := s.pool.QueryRow(ctx, fmt.Sprintf(`SELECT count(*) FROM (%s) y %s`, inner, filter), args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	lim := q.Limit
	if lim <= 0 || lim > 500 {
		lim = 50
	}
	rows, err := s.pool.Query(ctx, fmt.Sprintf(`SELECT * FROM (%s) y %s ORDER BY %s LIMIT %d OFFSET %d`, inner, filter, order, lim, q.Offset), args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	var out []*Entry
	for rows.Next() {
		var rk int
		var sm float32
		var nn string
		e, err := scan(rows, &rk, &sm, &nn)
		if err != nil {
			return nil, 0, err
		}
		out = append(out, e)
	}
	return out, total, rows.Err()
}

// Get returns one visible entry with its related vendor, series and platform.
func (s *Service) Get(ctx context.Context, kind, id string) (*Entry, error) {
	sh, ok := shape[kind]
	if !ok {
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
	e, err := scan(s.pool.QueryRow(ctx, fmt.Sprintf(`SELECT %s, %s, %s FROM %s WHERE t.id = $1 AND (t.source = 'pack' OR t.org_id = $2)`, common, sh.refs, sh.extra, sh.from), uid, org))
	if err != nil {
		return nil, apierr.NotFound
	}
	return e, nil
}
