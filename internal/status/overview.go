package status

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

// OverviewRow is one device on the metrics page: how it answers pings over the last 24 hours.
type OverviewRow struct {
	NodeID    string     `json:"node_id"`
	Name      string     `json:"name"`
	Zone      string     `json:"zone"`
	Type      string     `json:"type"`
	State     string     `json:"state"`
	LatencyMs *float64   `json:"latency_ms"` // the latest ping round trip
	AvgMs     *float64   `json:"avg_ms"`     // average over 24 hours
	MaxMs     *float64   `json:"max_ms"`     // slowest over 24 hours
	LossPct   float64    `json:"loss_pct"`   // pings that got no reply, over 24 hours
	Uptime    *float64   `json:"uptime_24h"` // null when nothing could be measured
	Samples   int        `json:"samples"`    // pings in the last 24 hours
	Spark     []*float64 `json:"spark"`      // 24 hourly averages, oldest first; null for an hour without replies
	LastAt    *time.Time `json:"last_check_at"`
}

// Overview returns one row per device the caller can see, ordered by name.
func (a *API) Overview(ctx context.Context, p *identity.Principal, q, zone, state string, limit, offset int) ([]OverviewRow, int, error) {
	now := a.now()
	since := now.Add(-24 * time.Hour)
	rows, err := a.pool.Query(ctx, `
		SELECT n.id::text, n.name, z.name, n.type_id, n.status,
		       l.latency_ms, l.at,
		       coalesce(s.samples, 0), s.avg_ms, s.max_ms, coalesce(s.lost, 0)
		FROM nodes n JOIN zones z ON z.id = n.zone_id
		LEFT JOIN LATERAL (SELECT latency_ms, at FROM check_results WHERE node_id = n.id AND kind='icmp' AND ok ORDER BY at DESC LIMIT 1) l ON true
		LEFT JOIN LATERAL (SELECT count(*)::int AS samples, avg(latency_ms) FILTER (WHERE ok) AS avg_ms, max(latency_ms) FILTER (WHERE ok) AS max_ms,
		                          count(*) FILTER (WHERE NOT ok)::int AS lost
		                   FROM check_results WHERE node_id = n.id AND kind='icmp' AND at >= $1) s ON true
		WHERE n.archived_at IS NULL AND ($2 = '' OR n.name ILIKE '%' || $2 || '%') AND ($3 = '' OR z.name = $3) AND ($4 = '' OR n.status = $4)
		ORDER BY lower(n.name)`, since, q, zone, state)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	var all []OverviewRow
	for rows.Next() {
		var r OverviewRow
		var lost int
		if err := rows.Scan(&r.NodeID, &r.Name, &r.Zone, &r.Type, &r.State, &r.LatencyMs, &r.LastAt, &r.Samples, &r.AvgMs, &r.MaxMs, &lost); err != nil {
			return nil, 0, err
		}
		if !p.CanIn("node.read", r.Zone) {
			continue
		}
		if r.Samples > 0 {
			r.LossPct = float64(int(float64(lost)/float64(r.Samples)*10000+0.5)) / 100
		}
		r.Spark = make([]*float64, 24)
		all = append(all, r)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	total := len(all)
	if offset > total {
		offset = total
	}
	end := total
	if limit > 0 && offset+limit < end {
		end = offset + limit
	}
	page := all[offset:end]
	ids := make([]string, 0, len(page))
	pos := map[string]int{}
	for i, r := range page {
		ids = append(ids, r.NodeID)
		pos[r.NodeID] = i
	}
	if len(ids) == 0 {
		return []OverviewRow{}, total, nil
	}
	hr, err := a.pool.Query(ctx, `SELECT node_id::text, floor(extract(epoch FROM ($2::timestamptz - at)) / 3600)::int AS back, avg(latency_ms) FILTER (WHERE ok)
		FROM check_results WHERE node_id::text = ANY($1) AND kind='icmp' AND at >= $2::timestamptz - interval '24 hours' GROUP BY 1, 2`, ids, now)
	if err != nil {
		return nil, 0, err
	}
	defer hr.Close()
	for hr.Next() {
		var id string
		var back int
		var avg *float64
		if err := hr.Scan(&id, &back, &avg); err != nil {
			return nil, 0, err
		}
		if back >= 0 && back < 24 {
			page[pos[id]].Spark[23-back] = avg
		}
	}
	up, err := a.Uptime(ctx, p, ids)
	if err != nil {
		return nil, 0, err
	}
	for i := range page {
		if u, ok := up[page[i].NodeID]; ok {
			page[i].Uptime = u["24h"]
		}
	}
	return page, total, nil
}

// OverviewRoutes mounts GET /metrics/overview.
func (a *API) OverviewRoutes(r chi.Router) {
	r.Get("/metrics/overview", func(w http.ResponseWriter, r *http.Request) {
		p := identity.PrincipalFrom(r.Context())
		if p == nil || !hasAny(p, "node.read") {
			apierr.Write(w, apierr.Forbidden)
			return
		}
		q := r.URL.Query()
		lim, _ := strconv.Atoi(q.Get("limit"))
		off, _ := strconv.Atoi(q.Get("cursor"))
		if lim <= 0 || lim > 200 {
			lim = 50
		}
		items, total, err := a.Overview(r.Context(), p, q.Get("q"), q.Get("zone"), q.Get("status"), lim, off)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		next := ""
		if off+len(items) < total {
			next = strconv.Itoa(off + len(items))
		}
		nhttp.WriteJSON(w, 200, map[string]any{"items": items, "total": total, "next_cursor": next})
	})
}
