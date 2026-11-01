package discovery

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"

	"github.com/jooservices/network-management/internal/discovery/fingerprint"
)

// ensureRules writes the built-in rule pack into discovery_rules once per process. Pack rows follow the code; local rows are never touched.
func (s *Service) ensureRules(ctx context.Context) error {
	s.rulesMu.Lock()
	defer s.rulesMu.Unlock()
	if s.rulesReady {
		return nil
	}
	for _, r := range fingerprint.Pack() {
		m, _ := json.Marshal(r.Match)
		o, _ := json.Marshal(r.Output)
		if _, err := s.pool.Exec(ctx, `INSERT INTO discovery_rules (id, source, slug, weight, match, output) VALUES ($1,'pack',$2,$3,$4,$5)
			ON CONFLICT (slug) DO UPDATE SET weight=EXCLUDED.weight, match=EXCLUDED.match, output=EXCLUDED.output, updated_at=now() WHERE discovery_rules.source='pack'`,
			uuid.Must(uuid.NewV7()), r.ID, r.Weight, m, o); err != nil {
			return err
		}
	}
	s.rulesReady = true
	return nil
}

func (s *Service) fetchRules(ctx context.Context) ([]fingerprint.Rule, error) {
	rows, err := s.pool.Query(ctx, `SELECT slug, source, weight, match, output FROM discovery_rules WHERE enabled ORDER BY slug`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []fingerprint.Rule
	for rows.Next() {
		var r fingerprint.Rule
		var m, o []byte
		if err := rows.Scan(&r.ID, &r.Source, &r.Weight, &m, &o); err != nil {
			return nil, err
		}
		if json.Unmarshal(m, &r.Match) != nil || json.Unmarshal(o, &r.Output) != nil {
			continue // a rule that cannot be read is skipped, never fatal
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// fetchHints turns the catalog's models (identifiers, OUIs, LLDP strings) into built-in rules.
func (s *Service) fetchHints(ctx context.Context) ([]fingerprint.Hint, error) {
	rows, err := s.pool.Query(ctx, `SELECT m.slug, v.slug, coalesce(se.slug,''), coalesce(p.slug,''), m.name, v.name, coalesce(se.name,''), coalesce(p.name,''), m.category,
			m.sysobjectid_prefixes, m.oui_hints, m.lldp_strings
		FROM catalog_models m JOIN catalog_vendors v ON v.id=m.vendor_id LEFT JOIN catalog_series se ON se.id=m.series_id LEFT JOIN catalog_platforms p ON p.id=m.default_platform_id
		WHERE m.retired_at IS NULL AND (cardinality(m.sysobjectid_prefixes) > 0 OR cardinality(m.oui_hints) > 0 OR cardinality(m.lldp_strings) > 0)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []fingerprint.Hint
	for rows.Next() {
		var h fingerprint.Hint
		if err := rows.Scan(&h.Model, &h.Vendor, &h.Series, &h.Platform, &h.ModelName, &h.VendorName, &h.SeriesName, &h.PlatformName, &h.Category, &h.SysOIDs, &h.OUIs, &h.LLDPs); err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}
