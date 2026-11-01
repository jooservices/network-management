package inventory

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"strings"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
)

// ImportColumns is the CSV header the import understands.
var ImportColumns = []string{"name", "type", "vendor", "series", "model", "ip", "mac", "zone", "tags"}

// ImportRow is one checked line of an import.
type ImportRow struct {
	Line     int               `json:"line"`
	Data     map[string]string `json:"data"`
	Errors   []string          `json:"errors"`
	Warnings []string          `json:"warnings"`
	Skip     bool              `json:"skip"`
}

// ImportResult is the outcome of checking or applying an import.
type ImportResult struct {
	Rows    []ImportRow `json:"rows"`
	Valid   int         `json:"valid"`
	Skipped int         `json:"skipped"`
	Invalid int         `json:"invalid"`
	Created int         `json:"created"`
}

func parseRows(format string, data []byte) ([]map[string]string, error) {
	if len(strings.TrimSpace(string(data))) == 0 {
		return nil, apierr.Field("data", "field_required", "Paste CSV or JSON, or choose a file.")
	}
	var rows []map[string]string
	switch format {
	case "json":
		var raw struct {
			Nodes []map[string]any `json:"nodes"`
		}
		var list []map[string]any
		if err := json.Unmarshal(data, &list); err != nil {
			if err2 := json.Unmarshal(data, &raw); err2 != nil {
				return nil, apierr.Field("data", "json_invalid", "Could not read the JSON: "+err.Error())
			}
			list = raw.Nodes
		}
		for _, o := range list {
			r := map[string]string{}
			for _, k := range ImportColumns {
				switch v := o[k].(type) {
				case string:
					r[k] = v
				case []any:
					parts := []string{}
					for _, x := range v {
						parts = append(parts, fmt.Sprint(x))
					}
					r[k] = strings.Join(parts, ";")
				}
			}
			if ips, ok := o["ips"].([]any); ok && len(ips) > 0 && r["ip"] == "" {
				r["ip"] = fmt.Sprint(ips[0])
			}
			rows = append(rows, r)
		}
	case "csv", "":
		cr := csv.NewReader(strings.NewReader(string(data)))
		cr.FieldsPerRecord = -1
		recs, err := cr.ReadAll()
		if err != nil || len(recs) == 0 {
			return nil, apierr.Field("data", "csv_invalid", "Could not read the CSV.")
		}
		hdr := make([]string, len(recs[0]))
		hasName := false
		for i, h := range recs[0] {
			hdr[i] = strings.ToLower(strings.TrimSpace(h))
			hasName = hasName || hdr[i] == "name"
		}
		if !hasName {
			return nil, apierr.Field("data", "csv_header", "The first row must be a header that includes a name column. Expected: "+strings.Join(ImportColumns, ", ")+".")
		}
		for _, rec := range recs[1:] {
			r := map[string]string{}
			for i, h := range hdr {
				if i < len(rec) {
					r[h] = strings.TrimSpace(rec[i])
				}
			}
			rows = append(rows, r)
		}
	default:
		return nil, apierr.Field("format", "field_invalid", "The format is csv or json.")
	}
	if len(rows) > 5000 {
		return nil, apierr.Field("data", "too_many_rows", "An import takes up to 5000 rows. Split the file.")
	}
	return rows, nil
}

func rowInput(r map[string]string) NodeInput {
	in := NodeInput{Name: sp(r["name"]), Vendor: sp(r["vendor"]), Series: sp(r["series"]), Model: sp(r["model"])}
	t := r["type"]
	if t == "" {
		t = "other"
	}
	in.Type = &t
	if r["zone"] != "" {
		in.Zone = sp(r["zone"])
	}
	if r["ip"] != "" {
		in.IPs = &[]string{r["ip"]}
	}
	if r["mac"] != "" {
		in.Interfaces = &[]InterfaceIn{{Name: "eth0", MAC: r["mac"]}}
	}
	if r["tags"] != "" {
		tags := []string{}
		for _, x := range strings.FieldsFunc(r["tags"], func(c rune) bool { return c == ';' || c == '|' }) {
			tags = append(tags, x)
		}
		in.Tags = &tags
	}
	return in
}

func sp(s string) *string { return &s }

// CheckImport reads the data and reports, per row, what would happen. Nothing is written.
func (s *Service) CheckImport(ctx context.Context, p *identity.Principal, format string, data []byte) (*ImportResult, error) {
	if p == nil || !p.Can("import") {
		return nil, apierr.Forbidden
	}
	raw, err := parseRows(format, data)
	if err != nil {
		return nil, err
	}
	res := &ImportResult{}
	existing := map[string]bool{}
	rows, err := s.pool.Query(ctx, `SELECT lower(n.name) || '|' || lower(z.name) FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.archived_at IS NULL`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var k string
		_ = rows.Scan(&k)
		existing[k] = true
	}
	rows.Close()
	zones := map[string]bool{}
	zs, _ := s.Zones(ctx)
	for _, z := range zs {
		zones[strings.ToLower(z.Name)] = true
	}
	seen := map[string]bool{}
	for i, r := range raw {
		row := ImportRow{Line: i + 2, Data: r, Errors: []string{}, Warnings: []string{}}
		in := rowInput(r)
		tx, err := s.pool.Begin(ctx)
		if err != nil {
			return nil, err
		}
		zoneName := r["zone"]
		if zoneName != "" && !zones[strings.ToLower(zoneName)] {
			row.Warnings = append(row.Warnings, fmt.Sprintf("zone %q will be created", zoneName))
			in.Zone = nil
		}
		v, err := s.validate(ctx, tx, &in, true)
		_ = tx.Rollback(ctx)
		if err != nil {
			return nil, err
		}
		for _, fe := range v.Errors {
			row.Errors = append(row.Errors, fe.Field+": "+fe.Message)
		}
		zn := zoneName
		if zn == "" {
			zn = "Unassigned"
		}
		key := strings.ToLower(r["name"]) + "|" + strings.ToLower(zn)
		if r["name"] != "" && existing[key] {
			row.Warnings = append(row.Warnings, "already exists, will be skipped")
			row.Skip = true
		} else if seen[key] {
			row.Errors = append(row.Errors, "name: duplicate name in the file")
		}
		seen[key] = true
		switch {
		case len(row.Errors) > 0:
			res.Invalid++
		case row.Skip:
			res.Skipped++
		default:
			res.Valid++
		}
		res.Rows = append(res.Rows, row)
	}
	return res, nil
}

// ApplyImport re-checks the data and creates every valid, new row. Missing zones are created.
func (s *Service) ApplyImport(ctx context.Context, p *identity.Principal, format string, data []byte) (*ImportResult, error) {
	res, err := s.CheckImport(ctx, p, format, data)
	if err != nil {
		return nil, err
	}
	for i := range res.Rows {
		row := &res.Rows[i]
		if len(row.Errors) > 0 || row.Skip {
			continue
		}
		if z := row.Data["zone"]; z != "" {
			if _, err := s.CreateZone(ctx, p, z, "", ""); err != nil {
				if pr, ok := err.(*apierr.Problem); !ok || pr.Code != "zone_name_taken" {
					row.Errors = append(row.Errors, "zone: "+err.Error())
					continue
				}
			}
		}
		if _, err := s.Create(ctx, p, rowInput(row.Data), SourceImport); err != nil {
			row.Errors = append(row.Errors, "could not be created")
			continue
		}
		res.Created++
	}
	res.Valid -= res.Valid - res.Created
	if res.Valid < 0 {
		res.Valid = 0
	}
	_ = s.audit.Record(ctx, s.pool, auditImport(p, res))
	return res, nil
}

// listAll pages through every node the query matches (the list endpoint caps one page at 500).
func (s *Service) listAll(ctx context.Context, p *identity.Principal, q Query) ([]*Node, error) {
	q.Limit = 500
	var out []*Node
	for {
		page, total, err := s.List(ctx, p, q)
		if err != nil {
			return nil, err
		}
		out = append(out, page...)
		q.Offset += len(page)
		if len(page) == 0 || q.Offset >= total {
			return out, nil
		}
	}
}

// ExportCSV writes the nodes the caller can see and the query matches as CSV.
func (s *Service) ExportCSV(ctx context.Context, p *identity.Principal, w io.Writer, q Query) error {
	if p == nil || !p.Can("export") {
		return apierr.Forbidden
	}
	nodes, err := s.listAll(ctx, p, q)
	if err != nil {
		return err
	}
	cw := csv.NewWriter(w)
	_ = cw.Write(ImportColumns)
	for _, n := range nodes {
		ip, mac := "", ""
		if len(n.IPs) > 0 {
			ip = n.IPs[0].IP
		}
		if len(n.Interfaces) > 0 {
			mac = n.Interfaces[0].MAC
		}
		_ = cw.Write([]string{n.Name, n.Type, n.Vendor, n.Series, n.Model, ip, mac, n.Zone, strings.Join(n.Tags, ";")})
	}
	cw.Flush()
	return cw.Error()
}

// ExportJSON writes nodes and links the caller can see as JSON.
func (s *Service) ExportJSON(ctx context.Context, p *identity.Principal, w io.Writer, q Query) error {
	if p == nil || !p.Can("export") {
		return apierr.Forbidden
	}
	nodes, err := s.listAll(ctx, p, q)
	if err != nil {
		return err
	}
	links, err := s.Links(ctx, p, false)
	if err != nil {
		return err
	}
	byID := map[string]string{}
	out := []map[string]any{}
	for _, n := range nodes {
		byID[n.ID] = n.Name
		ips := []string{}
		for _, ip := range n.IPs {
			ips = append(ips, ip.IP)
		}
		out = append(out, map[string]any{"name": n.Name, "type": n.Type, "vendor": n.Vendor, "series": n.Series, "model": n.Model, "platform": n.Platform, "ips": ips, "zone": n.Zone, "tags": n.Tags})
	}
	ls := []map[string]any{}
	for _, l := range links {
		if byID[l.A] != "" && byID[l.B] != "" {
			ls = append(ls, map[string]any{"a": byID[l.A], "b": byID[l.B], "a_port": l.APort, "b_port": l.BPort, "speed": l.Speed, "kind": l.Kind})
		}
	}
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	return enc.Encode(map[string]any{"nodes": out, "links": ls})
}

func auditImport(p *identity.Principal, res *ImportResult) audit.Event {
	return audit.Event{Actor: p.Actor(), Action: "import.applied", TargetType: "import", TargetName: fmt.Sprintf("%d devices", res.Created), Detail: map[string]any{"created": res.Created, "skipped": res.Skipped, "invalid": res.Invalid}}
}
