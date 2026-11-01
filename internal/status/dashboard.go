package status

import (
	"context"
	"net/http"
	"sort"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
	"github.com/jooservices/network-management/internal/status/state"
)

// Problem is an offline or degraded node on the dashboard.
type Problem struct {
	NodeID   string    `json:"node_id"`
	NodeName string    `json:"node_name"`
	Zone     string    `json:"zone"`
	Status   string    `json:"status"`
	Severity string    `json:"severity"` // critical (offline), warning (degraded)
	Flags    []string  `json:"flags"`
	Reason   string    `json:"reason"`
	Message  string    `json:"message"`
	Since    time.Time `json:"since"`
	Duration int64     `json:"duration_seconds"`
}

// Highlight is an audit entry worth showing on the dashboard.
type Highlight struct {
	ID      string    `json:"id"`
	Actor   string    `json:"actor"`
	Message string    `json:"message"`
	At      time.Time `json:"at"`
}

// Count is one bar of a breakdown.
type Count struct {
	Label string `json:"label"`
	Count int    `json:"count"`
}

// ReviewQueue counts the discovery review queue by tab.
type ReviewQueue struct {
	Unrecognised int `json:"unrecognised"`
	Suggested    int `json:"suggested_identities"`
	Conflicts    int `json:"conflicts"`
	Ignored      int `json:"ignored"`
	Total        int `json:"total"`
}

// Dashboard is everything the home screen needs in one call.
type Dashboard struct {
	Counts     map[string]any `json:"counts"`
	Problems   []Problem      `json:"problems"`
	ByType     []Count        `json:"by_type"`
	ByZone     []Count        `json:"by_zone"`
	Activity   []Highlight    `json:"activity"`         // recent discovery and sync results (filled when those modules report)
	Highlights []Highlight    `json:"audit_highlights"` // only for people with audit.read
	Review     ReviewQueue    `json:"review_queue"`     // zeros for people without discovery.read
	Empty      bool           `json:"empty"`
	TabTitle   string         `json:"tab_title"` // "(2) Dashboard": offline nodes, powered off excluded
}

func sortCounts(m map[string]int) []Count {
	out := make([]Count, 0, len(m))
	for k, v := range m {
		out = append(out, Count{Label: k, Count: v})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Label < out[j].Label
	})
	return out
}

// Dashboard builds the home screen data for the caller's zones.
func (a *API) Dashboard(ctx context.Context, p *identity.Principal) (*Dashboard, error) {
	d := &Dashboard{Problems: []Problem{}, ByType: []Count{}, ByZone: []Count{}, Activity: []Highlight{}, Highlights: []Highlight{}}
	counts, err := a.Summary(ctx, p)
	if err != nil {
		return nil, err
	}
	d.Counts = counts
	d.Empty = counts["total"].(int) == 0
	rows, err := a.pool.Query(ctx, `SELECT n.id::text, n.name, z.name, t.label, n.status, n.flags, coalesce(s.reason,''), coalesce(s.reason_detail,''), coalesce(s.since, n.created_at)
		FROM nodes n JOIN zones z ON z.id=n.zone_id JOIN node_types t ON t.id=n.type_id LEFT JOIN node_status s ON s.node_id=n.id WHERE n.archived_at IS NULL`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := a.now()
	offline := 0
	byType, byZone := map[string]int{}, map[string]int{}
	for rows.Next() {
		var id, name, zone, typ, st, reason, detail string
		var flags []string
		var since time.Time
		if err := rows.Scan(&id, &name, &zone, &typ, &st, &flags, &reason, &detail, &since); err != nil {
			return nil, err
		}
		if !p.CanIn("node.read", zone) {
			continue
		}
		byType[typ]++
		byZone[zone]++
		if (st == state.Offline || st == state.Degraded) && reason != state.PoweredOff {
			sev := "warning"
			if st == state.Offline {
				sev = "critical"
			}
			d.Problems = append(d.Problems, Problem{NodeID: id, NodeName: name, Zone: zone, Status: st, Severity: sev, Flags: flags, Reason: reason,
				Message: state.ReasonText(reason, detail), Since: since, Duration: int64(now.Sub(since).Seconds())})
		}
		if st == state.Offline && reason != state.PoweredOff {
			offline++
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	d.ByType, d.ByZone = sortCounts(byType), sortCounts(byZone)
	sort.SliceStable(d.Problems, func(i, j int) bool { return d.Problems[i].Duration > d.Problems[j].Duration })
	d.TabTitle = "Dashboard"
	if offline > 0 {
		d.TabTitle = "(" + strconv.Itoa(offline) + ") Dashboard"
	}
	if hasAny(p, "audit.read") {
		hr, err := a.pool.Query(ctx, `SELECT id, at, actor_name, action, target_name FROM audit_events
			WHERE action IN ('credential.revealed','node.archived','settings.updated') OR action LIKE 'user.%' ORDER BY at DESC, id DESC LIMIT 10`)
		if err != nil {
			return nil, err
		}
		defer hr.Close()
		for hr.Next() {
			var h Highlight
			var id int64
			var action, target string
			if err := hr.Scan(&id, &h.At, &h.Actor, &action, &target); err != nil {
				return nil, err
			}
			h.ID = strconv.FormatInt(id, 10)
			h.Message = action + " " + target
			d.Highlights = append(d.Highlights, h)
		}
	}
	if hasAny(p, "discovery.read") {
		q, err := a.pool.Query(ctx, `SELECT tab, count(*) FROM discovery_candidates GROUP BY tab`)
		if err == nil {
			defer q.Close()
			for q.Next() {
				var tab string
				var n int
				if q.Scan(&tab, &n) != nil {
					continue
				}
				switch tab {
				case "unrecognised":
					d.Review.Unrecognised = n
				case "suggested":
					d.Review.Suggested = n
				case "conflicts":
					d.Review.Conflicts = n
				case "ignored":
					d.Review.Ignored = n
				}
			}
			d.Review.Total = d.Review.Unrecognised + d.Review.Suggested + d.Review.Conflicts
		}
	}
	return d, nil
}

// DashboardRoutes mounts GET /dashboard/summary.
func (a *API) DashboardRoutes(r chi.Router) {
	r.Get("/dashboard/summary", func(w http.ResponseWriter, r *http.Request) {
		p := identity.PrincipalFrom(r.Context())
		if p == nil || !hasAny(p, "node.read") {
			apierr.Write(w, apierr.Forbidden)
			return
		}
		d, err := a.Dashboard(r.Context(), p)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, d)
	})
}
