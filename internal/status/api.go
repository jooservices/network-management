package status

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
	"github.com/jooservices/network-management/internal/status/state"
)

// API serves status, history, uptime, check overrides and maintenance windows.
type API struct {
	pool  *pgxpool.Pool
	audit audit.Writer
	now   func() time.Time
}

// NewAPI returns the read and settings side of the status module.
func NewAPI(pool *pgxpool.Pool, now func() time.Time) *API {
	if now == nil {
		now = time.Now
	}
	return &API{pool: pool, now: now}
}

// Current is what the product shows for one node.
type Current struct {
	NodeID     string     `json:"node_id"`
	State      string     `json:"state"`
	Flags      []string   `json:"flags"`
	Reason     string     `json:"reason"`
	ReasonText string     `json:"reason_text"`
	Since      time.Time  `json:"since"`
	LastCheck  *time.Time `json:"last_check_at"`
	Checks     []CheckRow `json:"checks"`
}

// CheckRow is one check of a node with its latest result.
type CheckRow struct {
	Kind       string     `json:"kind"`
	Port       int        `json:"port"`
	Critical   bool       `json:"critical"`
	Disabled   bool       `json:"disabled"`
	Interval   *int       `json:"interval_seconds"`
	LastOK     *bool      `json:"last_ok"`
	LatencyMs  *float64   `json:"last_latency_ms"`
	LastReason string     `json:"last_reason,omitempty"`
	LastAt     *time.Time `json:"last_at"`
}

func (a *API) nodeZone(ctx context.Context, p *identity.Principal, id string) (string, error) {
	uid, err := uuid.Parse(id)
	if err != nil {
		return "", apierr.NotFound
	}
	var zone string
	if err := a.pool.QueryRow(ctx, `SELECT z.name FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.id=$1`, uid).Scan(&zone); err != nil {
		return "", apierr.NotFound
	}
	if !p.CanIn("node.read", zone) {
		return "", apierr.NotFound
	}
	return zone, nil
}

// Node returns the current status and check set of a node.
func (a *API) Node(ctx context.Context, p *identity.Principal, id string) (*Current, error) {
	if _, err := a.nodeZone(ctx, p, id); err != nil {
		return nil, err
	}
	c := &Current{NodeID: id, State: state.Unknown, Flags: []string{}, Reason: state.NeverChecked, Checks: []CheckRow{}}
	var detail string
	err := a.pool.QueryRow(ctx, `SELECT state, flags, reason, reason_detail, since, last_check_at FROM node_status WHERE node_id::text=$1`, id).Scan(&c.State, &c.Flags, &c.Reason, &detail, &c.Since, &c.LastCheck)
	if err != nil && err != pgx.ErrNoRows {
		return nil, err
	}
	c.ReasonText = state.ReasonText(c.Reason, detail)
	rows, err := a.pool.Query(ctx, `
		WITH want AS (
			SELECT 'icmp'::text AS kind, 0 AS port, (SELECT count(*) FROM node_ips WHERE node_id::text=$1) > 0 AS present
			UNION ALL SELECT 'tcp', port, true FROM node_services WHERE node_id::text=$1 AND proto='tcp' AND state='open')
		SELECT w.kind, w.port, coalesce(o.critical, w.kind='icmp'), coalesce(o.disabled,false), o.interval_seconds,
		       r.ok, r.latency_ms, coalesce(r.reason,''), r.at
		FROM want w
		LEFT JOIN node_checks o ON o.node_id::text=$1 AND o.kind=w.kind AND o.port=w.port
		LEFT JOIN LATERAL (SELECT ok, latency_ms, reason, at FROM check_results WHERE node_id::text=$1 AND kind=w.kind AND port=w.port ORDER BY at DESC LIMIT 1) r ON true
		WHERE w.present ORDER BY w.kind, w.port`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var r CheckRow
		if err := rows.Scan(&r.Kind, &r.Port, &r.Critical, &r.Disabled, &r.Interval, &r.LastOK, &r.LatencyMs, &r.LastReason, &r.LastAt); err != nil {
			return nil, err
		}
		c.Checks = append(c.Checks, r)
	}
	return c, rows.Err()
}

// Summary counts the nodes the caller can see by shown state.
func (a *API) Summary(ctx context.Context, p *identity.Principal) (map[string]any, error) {
	rows, err := a.pool.Query(ctx, `SELECT z.name, n.status, coalesce(s.reason,''), 'unreachable' = ANY(n.flags), count(*)
		FROM nodes n JOIN zones z ON z.id=n.zone_id LEFT JOIN node_status s ON s.node_id=n.id
		WHERE n.archived_at IS NULL GROUP BY 1,2,3,4`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := map[string]int{state.Online: 0, state.Degraded: 0, state.Offline: 0, state.Maintenance: 0, state.Unknown: 0}
	total, poweredOff, unreachable := 0, 0, 0
	for rows.Next() {
		var zone, st, reason string
		var unr bool
		var n int
		if err := rows.Scan(&zone, &st, &reason, &unr, &n); err != nil {
			return nil, err
		}
		if !p.CanIn("node.read", zone) {
			continue
		}
		counts[st] += n
		total += n
		if st == state.Offline && reason == state.PoweredOff {
			poweredOff += n
		}
		if unr {
			unreachable += n
		}
	}
	return map[string]any{"total": total, "online": counts[state.Online], "degraded": counts[state.Degraded], "offline": counts[state.Offline],
		"maintenance": counts[state.Maintenance], "unknown": counts[state.Unknown], "powered_off": poweredOff, "unreachable": unreachable}, rows.Err()
}

// Event is one period spent in a shown state.
type Event struct {
	State    string     `json:"state"`
	Flags    []string   `json:"flags"`
	Reason   string     `json:"reason"`
	Text     string     `json:"reason_text"`
	Started  time.Time  `json:"started_at"`
	Ended    *time.Time `json:"ended_at"`
	Duration int64      `json:"duration_seconds"`
}

func (a *API) events(ctx context.Context, id string, from, to time.Time) ([]Event, error) {
	rows, err := a.pool.Query(ctx, `SELECT state, flags, reason, detail, started_at, ended_at FROM status_events
		WHERE node_id::text=$1 AND started_at < $3 AND (ended_at IS NULL OR ended_at > $2) ORDER BY started_at`, id, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := a.now()
	out := []Event{}
	for rows.Next() {
		var e Event
		var detail string
		if err := rows.Scan(&e.State, &e.Flags, &e.Reason, &detail, &e.Started, &e.Ended); err != nil {
			return nil, err
		}
		e.Text = state.ReasonText(e.Reason, detail)
		end := now
		if e.Ended != nil {
			end = *e.Ended
		}
		e.Duration = int64(end.Sub(e.Started).Seconds())
		out = append(out, e)
	}
	return out, rows.Err()
}

// History lists the state changes of a node in a range (default: last 7 days).
func (a *API) History(ctx context.Context, p *identity.Principal, id string, from, to time.Time) ([]Event, error) {
	if _, err := a.nodeZone(ctx, p, id); err != nil {
		return nil, err
	}
	return a.events(ctx, id, from, to)
}

// Uptime is the share of time a node was up over a period, or nil when there was nothing to measure.
func uptime(evs []Event, from, to, now time.Time) *float64 {
	var up, down time.Duration
	for _, e := range evs {
		s, en := e.Started, now
		if e.Ended != nil {
			en = *e.Ended
		}
		if s.Before(from) {
			s = from
		}
		if en.After(to) {
			en = to
		}
		if !en.After(s) {
			continue
		}
		d := en.Sub(s)
		switch {
		case e.State == state.Online || e.State == state.Degraded:
			up += d
		case e.State == state.Maintenance || e.State == state.Unknown || (e.State == state.Offline && e.Reason == state.PoweredOff):
			// not counted either way
		default:
			down += d
		}
	}
	if up+down == 0 {
		return nil
	}
	v := math.Round(float64(up)/float64(up+down)*10000) / 100
	return &v
}

// Uptime returns 24 h / 7 d / 30 d uptime for up to 200 nodes.
func (a *API) Uptime(ctx context.Context, p *identity.Principal, ids []string) (map[string]map[string]*float64, error) {
	if len(ids) > 200 {
		return nil, apierr.Field("nodeIds", "too_many", "Ask for at most 200 nodes at a time.")
	}
	now := a.now()
	out := map[string]map[string]*float64{}
	for _, id := range ids {
		if _, err := a.nodeZone(ctx, p, id); err != nil {
			continue // not visible: leave it out rather than reveal it
		}
		evs, err := a.events(ctx, id, now.AddDate(0, 0, -30), now)
		if err != nil {
			return nil, err
		}
		out[id] = map[string]*float64{
			"24h": uptime(evs, now.Add(-24*time.Hour), now, now),
			"7d":  uptime(evs, now.AddDate(0, 0, -7), now, now),
			"30d": uptime(evs, now.AddDate(0, 0, -30), now, now),
		}
	}
	return out, nil
}

// Point is one latency sample bucket.
type Point struct {
	T       time.Time `json:"t"`
	AvgMs   *float64  `json:"avgMs"`
	MaxMs   *float64  `json:"maxMs"`
	LossPct float64   `json:"lossPct"`
}

// Latency returns ICMP latency buckets (at most 1,000 points).
func (a *API) Latency(ctx context.Context, p *identity.Principal, id string, from, to time.Time, step time.Duration) ([]Point, error) {
	if _, err := a.nodeZone(ctx, p, id); err != nil {
		return nil, err
	}
	if min := to.Sub(from) / 1000; step < min {
		step = min
	}
	if step < time.Second {
		step = time.Second
	}
	rows, err := a.pool.Query(ctx, `SELECT date_bin(make_interval(secs => $4), at, $2::timestamptz) AS t, avg(latency_ms) FILTER (WHERE ok), max(latency_ms) FILTER (WHERE ok),
		100.0 * count(*) FILTER (WHERE NOT ok) / count(*) FROM check_results WHERE node_id::text=$1 AND kind='icmp' AND at BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1`, id, from, to, step.Seconds())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Point{}
	for rows.Next() {
		var pt Point
		if err := rows.Scan(&pt.T, &pt.AvgMs, &pt.MaxMs, &pt.LossPct); err != nil {
			return nil, err
		}
		out = append(out, pt)
	}
	return out, rows.Err()
}

// CheckPatch changes one check of a node.
type CheckPatch struct {
	Critical *bool `json:"critical"`
	Interval *int  `json:"interval_seconds"`
	Disabled *bool `json:"disabled"`
}

// SetCheck stores an override for one check (needs node.write in the node's zone).
func (a *API) SetCheck(ctx context.Context, p *identity.Principal, id, kind string, port int, in CheckPatch) error {
	zone, err := a.nodeZone(ctx, p, id)
	if err != nil {
		return err
	}
	if !p.CanIn("node.write", zone) {
		return apierr.Forbidden
	}
	if kind != "icmp" && kind != "tcp" && kind != "snmp" {
		return apierr.NotFound
	}
	if in.Interval != nil && (*in.Interval < 10 || *in.Interval > 600) {
		return apierr.Field("interval_seconds", "out_of_range", "Choose 10 to 600 seconds.")
	}
	tx, err := a.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO node_checks (node_id, kind, port, critical, interval_seconds, disabled) VALUES ($1,$2,$3,$4,$5,coalesce($6,false))
		ON CONFLICT (node_id, kind, port) DO UPDATE SET critical=coalesce($4, node_checks.critical), interval_seconds=coalesce($5, node_checks.interval_seconds), disabled=coalesce($6, node_checks.disabled)`,
		id, kind, port, in.Critical, in.Interval, in.Disabled); err != nil {
		return err
	}
	if err := a.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "status.check.updated", TargetType: "node", TargetID: id, TargetName: kind + ":" + strconv.Itoa(port)}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Window is a maintenance window.
type Window struct {
	ID         string     `json:"id"`
	ScopeType  string     `json:"scope_type"`
	ScopeValue string     `json:"scope_value"`
	Kind       string     `json:"kind"`
	StartsAt   *time.Time `json:"starts_at"`
	EndsAt     *time.Time `json:"ends_at"`
	Cron       string     `json:"cron,omitempty"`
	Duration   *int       `json:"duration_minutes,omitempty"`
	Note       string     `json:"note"`
	CreatedBy  string     `json:"created_by"`
	State      string     `json:"state"` // scheduled, active, ended
}

// WindowInput creates a window.
type WindowInput struct {
	ScopeType  string     `json:"scope_type"`
	ScopeValue string     `json:"scope_value"`
	Kind       string     `json:"kind"`
	StartsAt   *time.Time `json:"starts_at"`
	EndsAt     *time.Time `json:"ends_at"`
	Cron       string     `json:"cron"`
	Duration   int        `json:"duration_minutes"`
	Note       string     `json:"note"`
}

func (a *API) canScope(ctx context.Context, p *identity.Principal, typ, val string) (bool, error) {
	switch typ {
	case "node":
		z, err := a.nodeZone(ctx, p, val)
		if err != nil {
			return false, nil
		}
		return p.CanIn("node.write", z), nil
	case "zone":
		var ok bool
		if err := a.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM zones WHERE name=$1)`, val).Scan(&ok); err != nil || !ok {
			return false, err
		}
		return p.CanIn("node.write", val), nil
	default:
		return p.Can("node.write"), nil
	}
}

// CreateWindow adds a maintenance window.
func (a *API) CreateWindow(ctx context.Context, p *identity.Principal, in WindowInput) (*Window, error) {
	bad := &apierr.Validation{}
	if in.ScopeType != "node" && in.ScopeType != "tag" && in.ScopeType != "zone" {
		bad.Add("scope_type", "invalid", "Choose node, tag or zone.")
	}
	if strings.TrimSpace(in.ScopeValue) == "" {
		bad.Add("scope_value", "required", "Say which node, tag or zone.")
	}
	switch in.Kind {
	case "once":
		if in.StartsAt == nil || in.EndsAt == nil || !in.EndsAt.After(*in.StartsAt) {
			bad.Add("ends_at", "invalid", "Give a start and an end, with the end after the start.")
		}
	case "recurring":
		if _, err := parseCron(in.Cron); err != nil {
			bad.Add("cron", "invalid", err.Error())
		}
		if in.Duration < 1 || in.Duration > 10080 {
			bad.Add("duration_minutes", "out_of_range", "Choose 1 to 10080 minutes.")
		}
	default:
		bad.Add("kind", "invalid", "Choose once or recurring.")
	}
	if !bad.Empty() {
		return nil, bad
	}
	ok, err := a.canScope(ctx, p, in.ScopeType, in.ScopeValue)
	if err != nil {
		return nil, err
	}
	if !ok {
		if in.ScopeType == "node" || in.ScopeType == "zone" {
			return nil, apierr.Field("scope_value", "unknown", "No such "+in.ScopeType+" that you can change.")
		}
		return nil, apierr.Forbidden
	}
	id := uuid.Must(uuid.NewV7()).String()
	tx, err := a.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var dur any
	if in.Kind == "recurring" {
		dur = in.Duration
	}
	if _, err := tx.Exec(ctx, `INSERT INTO maintenance_windows (id, scope_type, scope_value, kind, starts_at, ends_at, cron, duration_minutes, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
		id, in.ScopeType, in.ScopeValue, in.Kind, in.StartsAt, in.EndsAt, in.Cron, dur, in.Note, p.Name); err != nil {
		return nil, err
	}
	if err := a.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "maintenance.created", TargetType: in.ScopeType, TargetID: id, TargetName: in.ScopeValue, Detail: map[string]any{"kind": in.Kind, "note": in.Note}}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return a.window(ctx, id)
}

func (a *API) window(ctx context.Context, id string) (*Window, error) {
	ws, err := a.windows(ctx, id)
	if err != nil || len(ws) == 0 {
		return nil, apierr.NotFound
	}
	return &ws[0], nil
}

func (a *API) windows(ctx context.Context, only string) ([]Window, error) {
	rows, err := a.pool.Query(ctx, `SELECT id::text, scope_type, scope_value, kind, starts_at, ends_at, cron, duration_minutes, note, created_by, ended_early_at
		FROM maintenance_windows WHERE ($1 = '' OR id::text = $1) ORDER BY created_at DESC`, only)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := a.now()
	out := []Window{}
	for rows.Next() {
		var w Window
		var early *time.Time
		if err := rows.Scan(&w.ID, &w.ScopeType, &w.ScopeValue, &w.Kind, &w.StartsAt, &w.EndsAt, &w.Cron, &w.Duration, &w.Note, &w.CreatedBy, &early); err != nil {
			return nil, err
		}
		switch {
		case early != nil:
			w.State = "ended"
		case w.Kind == "once" && now.After(*w.EndsAt):
			w.State = "ended"
		case w.Kind == "once" && now.Before(*w.StartsAt):
			w.State = "scheduled"
		default:
			w.State = "active"
			if w.Kind == "recurring" {
				w.State = "scheduled" // recurring windows are active only while their cron slot runs; the checker decides
			}
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

// EndWindow stops a window now; DeleteWindow removes it.
func (a *API) EndWindow(ctx context.Context, p *identity.Principal, id string, remove bool) error {
	w, err := a.window(ctx, id)
	if err != nil {
		return err
	}
	if ok, err := a.canScope(ctx, p, w.ScopeType, w.ScopeValue); err != nil || !ok {
		if err != nil {
			return err
		}
		return apierr.Forbidden
	}
	tx, err := a.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	action := "maintenance.ended"
	if remove {
		action = "maintenance.deleted"
		_, err = tx.Exec(ctx, `DELETE FROM maintenance_windows WHERE id::text=$1`, id)
	} else {
		_, err = tx.Exec(ctx, `UPDATE maintenance_windows SET ended_early_at = now() WHERE id::text=$1 AND ended_early_at IS NULL`, id)
	}
	if err != nil {
		return err
	}
	if err := a.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: action, TargetType: w.ScopeType, TargetID: id, TargetName: w.ScopeValue}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func tm(r *http.Request, key string, def time.Time) (time.Time, bool) {
	v := r.URL.Query().Get(key)
	if v == "" {
		return def, true
	}
	t, err := time.Parse(time.RFC3339, v)
	return t, err == nil
}

func hasAny(p *identity.Principal, perm string) bool {
	for _, g := range p.Grants {
		if g.Permissions[perm] {
			return true
		}
	}
	return false
}

func (a *API) visible(ctx context.Context, p *identity.Principal, typ, val string) bool {
	if typ == "zone" {
		return p.CanIn("node.read", val)
	}
	_, err := a.nodeZone(ctx, p, val)
	return err == nil
}

// Routes mounts the status endpoints. Mount it inside a group that already requires a signed-in person.
func (a *API) Routes(r chi.Router) {
	a.DashboardRoutes(r)
	a.OverviewRoutes(r)
	// a permission held in any scope opens the door; the handlers then check the zone of what they touch
	needs := func(perm string, h func(w http.ResponseWriter, r *http.Request, p *identity.Principal)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			p := identity.PrincipalFrom(r.Context())
			if p == nil || !hasAny(p, perm) {
				apierr.Write(w, apierr.Forbidden)
				return
			}
			h(w, r, p)
		}
	}
	read := func(h func(w http.ResponseWriter, r *http.Request, p *identity.Principal)) http.HandlerFunc {
		return needs("node.read", h)
	}
	write := func(h func(w http.ResponseWriter, r *http.Request, p *identity.Principal)) http.HandlerFunc {
		return needs("node.write", h)
	}
	send := func(w http.ResponseWriter, status int, v any, err error) {
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, status, v)
	}
	decode := func(w http.ResponseWriter, r *http.Request, v any) bool {
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(v); err != nil {
			nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", "Send valid JSON with only the documented fields.")
			return false
		}
		return true
	}
	r.Get("/status/summary", read(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := a.Summary(r.Context(), p)
		send(w, 200, v, err)
	}))
	r.Get("/nodes/{id}/status", read(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := a.Node(r.Context(), p, chi.URLParam(r, "id"))
		send(w, 200, v, err)
	}))
	r.Get("/nodes/{id}/status/history", read(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		now := a.now()
		from, ok1 := tm(r, "from", now.AddDate(0, 0, -7))
		to, ok2 := tm(r, "to", now)
		if !ok1 || !ok2 {
			nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "from and to must be RFC 3339 times", "")
			return
		}
		v, err := a.History(r.Context(), p, chi.URLParam(r, "id"), from, to)
		send(w, 200, map[string]any{"items": v}, err)
	}))
	r.Get("/nodes/{id}/status/latency", read(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		now := a.now()
		from, ok1 := tm(r, "from", now.Add(-24*time.Hour))
		to, ok2 := tm(r, "to", now)
		secs, _ := strconv.Atoi(r.URL.Query().Get("step"))
		if !ok1 || !ok2 {
			nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "from and to must be RFC 3339 times", "")
			return
		}
		v, err := a.Latency(r.Context(), p, chi.URLParam(r, "id"), from, to, time.Duration(secs)*time.Second)
		send(w, 200, map[string]any{"items": v}, err)
	}))
	r.Get("/status/uptime", read(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var ids []string
		for _, s := range strings.Split(r.URL.Query().Get("nodeIds"), ",") {
			if s = strings.TrimSpace(s); s != "" {
				ids = append(ids, s)
			}
		}
		v, err := a.Uptime(r.Context(), p, ids)
		send(w, 200, map[string]any{"items": v}, err)
	}))
	r.Put("/nodes/{id}/checks/{kind}/{port}", write(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in CheckPatch
		if !decode(w, r, &in) {
			return
		}
		port, _ := strconv.Atoi(chi.URLParam(r, "port"))
		if err := a.SetCheck(r.Context(), p, chi.URLParam(r, "id"), chi.URLParam(r, "kind"), port, in); err != nil {
			apierr.Write(w, err)
			return
		}
		v, err := a.Node(r.Context(), p, chi.URLParam(r, "id"))
		send(w, 200, v, err)
	}))
	r.Get("/maintenance", read(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		all, err := a.windows(r.Context(), "")
		v := []Window{}
		for _, w := range all { // people only see windows for places they can see
			if w.ScopeType == "tag" || a.visible(r.Context(), p, w.ScopeType, w.ScopeValue) {
				v = append(v, w)
			}
		}
		send(w, 200, map[string]any{"items": v}, err)
	}))
	r.Post("/maintenance", write(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in WindowInput
		if !decode(w, r, &in) {
			return
		}
		v, err := a.CreateWindow(r.Context(), p, in)
		send(w, 201, v, err)
	}))
	r.Post("/maintenance/{id}/end", write(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := a.EndWindow(r.Context(), p, chi.URLParam(r, "id"), false); err != nil {
			apierr.Write(w, err)
			return
		}
		v, err := a.window(r.Context(), chi.URLParam(r, "id"))
		send(w, 200, v, err)
	}))
	r.Delete("/maintenance/{id}", write(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := a.EndWindow(r.Context(), p, chi.URLParam(r, "id"), true); err != nil {
			apierr.Write(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}

// NodeZone returns the zone name of a node (used by the live hub to filter events by scope).
func (a *API) NodeZone(ctx context.Context, id string) (string, bool) {
	var zone string
	err := a.pool.QueryRow(ctx, `SELECT z.name FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.id::text=$1`, id).Scan(&zone)
	return zone, err == nil
}
