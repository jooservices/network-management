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
	"github.com/jooservices/network-management/internal/status/state"
)

// Problem is an offline or degraded node on the dashboard.
type Problem struct {
	NodeID     string    `json:"node_id"`
	Name       string    `json:"name"`
	Zone       string    `json:"zone"`
	State      string    `json:"state"`
	Flags      []string  `json:"flags"`
	Reason     string    `json:"reason"`
	ReasonText string    `json:"reason_text"`
	Since      time.Time `json:"since"`
	Duration   int64     `json:"duration_seconds"`
}

// Highlight is an audit entry worth showing on the dashboard.
type Highlight struct {
	At     time.Time `json:"at"`
	Actor  string    `json:"actor"`
	Action string    `json:"action"`
	Target string    `json:"target"`
}

// Dashboard is everything the home screen needs in one call.
type Dashboard struct {
	Tiles      map[string]any `json:"tiles"`
	Problems   []Problem      `json:"problems"`
	ByType     map[string]int `json:"by_type"`
	ByZone     map[string]int `json:"by_zone"`
	Highlights []Highlight    `json:"audit_highlights"` // only for people with audit.read
	Attention  []string       `json:"needs_attention"`  // app-side problems; modules that are not deployed add nothing
	Empty      bool           `json:"empty"`
	TabTitle   string         `json:"tab_title"` // "(2) Dashboard": offline nodes, powered off excluded
}

// Dashboard builds the home screen data for the caller's zones.
func (a *API) Dashboard(ctx context.Context, p *identity.Principal) (*Dashboard, error) {
	d := &Dashboard{Problems: []Problem{}, ByType: map[string]int{}, ByZone: map[string]int{}, Highlights: []Highlight{}, Attention: []string{}}
	tiles, err := a.Summary(ctx, p)
	if err != nil {
		return nil, err
	}
	d.Tiles = tiles
	d.Empty = tiles["total"].(int) == 0
	rows, err := a.pool.Query(ctx, `SELECT n.id::text, n.name, z.name, n.type_id, n.status, n.flags, coalesce(s.reason,''), coalesce(s.reason_detail,''), coalesce(s.since, n.created_at)
		FROM nodes n JOIN zones z ON z.id=n.zone_id LEFT JOIN node_status s ON s.node_id=n.id WHERE n.archived_at IS NULL`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := a.now()
	offline := 0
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
		d.ByType[typ]++
		d.ByZone[zone]++
		if (st == state.Offline || st == state.Degraded) && reason != state.PoweredOff {
			d.Problems = append(d.Problems, Problem{NodeID: id, Name: name, Zone: zone, State: st, Flags: flags, Reason: reason, ReasonText: state.ReasonText(reason, detail), Since: since, Duration: int64(now.Sub(since).Seconds())})
		}
		if st == state.Offline && reason != state.PoweredOff {
			offline++
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	// longest first
	for i := 1; i < len(d.Problems); i++ {
		for j := i; j > 0 && d.Problems[j].Duration > d.Problems[j-1].Duration; j-- {
			d.Problems[j], d.Problems[j-1] = d.Problems[j-1], d.Problems[j]
		}
	}
	d.TabTitle = "Dashboard"
	if offline > 0 {
		d.TabTitle = "(" + strconv.Itoa(offline) + ") Dashboard"
	}
	if hasAny(p, "audit.read") {
		hr, err := a.pool.Query(ctx, `SELECT at, actor_name, action, target_name FROM audit_events
			WHERE action IN ('credential.revealed','node.archived','settings.updated') OR action LIKE 'user.%' ORDER BY at DESC, id DESC LIMIT 10`)
		if err != nil {
			return nil, err
		}
		defer hr.Close()
		for hr.Next() {
			var h Highlight
			if err := hr.Scan(&h.At, &h.Actor, &h.Action, &h.Target); err != nil {
				return nil, err
			}
			d.Highlights = append(d.Highlights, h)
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
