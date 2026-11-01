// Package status is the checker: it probes every monitored node, keeps one confirmed status per node with history, honours
// maintenance windows and parent outages, and tells the rest of the app through the event bus.
package status

import (
	"context"
	"encoding/json"
	"hash/fnv"
	"log/slog"
	"strconv"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/platform/events"
	"github.com/jooservices/network-management/internal/settings"
	"github.com/jooservices/network-management/internal/status/state"
)

// Event types published and consumed on the bus.
const (
	EventStatusChanged  = "node.status.changed"
	EventPowerChanged   = "node.power.changed"
	EventHealthReported = "node.health.reported"
)

// StatusChanged is the payload of node.status.changed.
type StatusChanged struct {
	NodeID string    `json:"nodeId"`
	From   string    `json:"from"`
	To     string    `json:"to"`
	Flags  []string  `json:"flags"`
	Reason string    `json:"reason"`
	At     time.Time `json:"at"`
}

// PowerChanged is the payload of node.power.changed (published by hypervisor sync).
type PowerChanged struct {
	NodeID string `json:"nodeId"`
	Power  string `json:"power"` // on, off, suspended
}

// HealthReported is the payload of node.health.reported (published by connectors).
type HealthReported struct {
	NodeID  string `json:"nodeId"`
	Healthy bool   `json:"healthy"`
	Reason  string `json:"reason"`
}

// Engine runs the checks.
type Engine struct {
	pool     *pgxpool.Pool
	prober   Prober
	bus      *events.Bus
	settings *settings.Service
	log      *slog.Logger
	now      func() time.Time
	Workers  int // concurrent probes (default 32)
	lastHK   time.Time
}

// NewEngine returns an Engine. bus may be nil; now defaults to time.Now.
func NewEngine(pool *pgxpool.Pool, prober Prober, bus *events.Bus, st *settings.Service, log *slog.Logger, now func() time.Time) *Engine {
	if now == nil {
		now = time.Now
	}
	if log == nil {
		log = slog.Default()
	}
	return &Engine{pool: pool, prober: prober, bus: bus, settings: st, log: log, now: now, Workers: 32}
}

type override struct {
	critical *bool
	interval *int
	disabled bool
}

type target struct {
	id, zone, host, addr  string
	ports                 []int
	mem                   state.Memory
	unhealthy, power      string
	prevState, prevReason string
	hasRow                bool
	over                  map[string]override // "kind:port"
}

func (e *Engine) config(ctx context.Context) (state.Config, time.Duration, *time.Location, error) {
	get := func(k string) int { v, _ := e.settings.Int(ctx, k); return v }
	cfg := state.Config{FailThreshold: get("status.fail_threshold"), RecoverThreshold: get("status.recover_threshold"), FlapChanges: get("status.flap_changes"),
		FlapWindow: time.Duration(get("status.flap_window_minutes")) * time.Minute, LatencyMs: get("status.latency_threshold_ms")}
	tz, _ := e.settings.Get(ctx, "organisation.time_zone")
	name, _ := tz.(string)
	loc, err := time.LoadLocation(name)
	if err != nil || name == "" {
		loc = time.UTC
	}
	return cfg, time.Duration(get("status.interval_seconds")) * time.Second, loc, nil
}

// jitter spreads first checks over one interval so thousands of nodes do not fire in the same second.
func jitter(id string, interval time.Duration) time.Duration {
	h := fnv.New32a()
	_, _ = h.Write([]byte(id))
	secs := int64(interval / time.Second)
	if secs < 1 {
		secs = 1
	}
	return time.Duration(int64(h.Sum32())%secs) * time.Second
}

func (e *Engine) due(ctx context.Context, now time.Time) ([]*target, error) {
	rows, err := e.pool.Query(ctx, `
		SELECT n.id::text, z.name, coalesce(n.host_id::text,''),
		       coalesce((SELECT host(i.ip) FROM node_ips i WHERE i.node_id = n.id ORDER BY i.is_primary DESC, i.ip LIMIT 1), ''),
		       coalesce(s.memory, '{}'), coalesce(s.unhealthy,''), coalesce(s.power,''), coalesce(s.state,''), coalesce(s.reason,''), s.node_id IS NOT NULL
		FROM nodes n JOIN zones z ON z.id = n.zone_id LEFT JOIN node_status s ON s.node_id = n.id
		WHERE n.archived_at IS NULL AND (s.node_id IS NULL OR s.next_check_at <= $1)
		ORDER BY coalesce(s.next_check_at, 'epoch') LIMIT 1000`, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*target
	ids := []string{}
	for rows.Next() {
		t := &target{over: map[string]override{}}
		var mem []byte
		if err := rows.Scan(&t.id, &t.zone, &t.host, &t.addr, &mem, &t.unhealthy, &t.power, &t.prevState, &t.prevReason, &t.hasRow); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(mem, &t.mem)
		out = append(out, t)
		ids = append(ids, t.id)
	}
	if err := rows.Err(); err != nil || len(out) == 0 {
		return out, err
	}
	byID := map[string]*target{}
	for _, t := range out {
		byID[t.id] = t
	}
	pr, err := e.pool.Query(ctx, `SELECT node_id::text, port FROM node_services WHERE node_id::text = ANY($1) AND proto='tcp' AND state='open' ORDER BY port`, ids)
	if err != nil {
		return nil, err
	}
	for pr.Next() {
		var id string
		var port int
		if err := pr.Scan(&id, &port); err != nil {
			pr.Close()
			return nil, err
		}
		byID[id].ports = append(byID[id].ports, port)
	}
	pr.Close()
	or, err := e.pool.Query(ctx, `SELECT node_id::text, kind, port, critical, interval_seconds, disabled FROM node_checks WHERE node_id::text = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer or.Close()
	for or.Next() {
		var id, kind string
		var port int
		var o override
		if err := or.Scan(&id, &kind, &port, &o.critical, &o.interval, &o.disabled); err != nil {
			return nil, err
		}
		byID[id].over[kind+":"+strconv.Itoa(port)] = o
	}
	return out, or.Err()
}

type probed struct {
	check state.Check
	probe Probe
	res   Result
}

func (e *Engine) probeAll(ctx context.Context, t *target) []probed {
	if t.addr == "" {
		return nil
	}
	var list []probed
	if o := t.over["icmp:0"]; !o.disabled {
		crit := true
		if o.critical != nil {
			crit = *o.critical
		}
		list = append(list, probed{check: state.Check{Kind: "icmp", Critical: crit}, probe: Probe{Kind: "icmp", Addr: t.addr}})
	}
	for _, port := range t.ports {
		o := t.over["tcp:"+strconv.Itoa(port)]
		if o.disabled {
			continue
		}
		crit := false
		if o.critical != nil {
			crit = *o.critical
		}
		list = append(list, probed{check: state.Check{Kind: "tcp", Port: port, Critical: crit}, probe: Probe{Kind: "tcp", Addr: t.addr, Port: port}})
	}
	for i := range list {
		pc, cancel := context.WithTimeout(ctx, 5*time.Second)
		list[i].res = e.prober.Probe(pc, list[i].probe)
		cancel()
		list[i].check.OK, list[i].check.Latency, list[i].check.Reason = list[i].res.OK, list[i].res.Latency, list[i].res.Reason
	}
	return list
}

// Round checks every node that is due and returns how many it handled.
func (e *Engine) Round(ctx context.Context) (int, error) {
	cfg, interval, loc, err := e.config(ctx)
	if err != nil {
		return 0, err
	}
	now := e.now()
	maint, err := e.activeMaintenance(ctx, now, loc)
	if err != nil {
		return 0, err
	}
	targets, err := e.due(ctx, now)
	if err != nil {
		return 0, err
	}
	results := make([][]probed, len(targets))
	sem := make(chan struct{}, max(1, e.Workers))
	var wg sync.WaitGroup
	for i, t := range targets {
		wg.Add(1)
		sem <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			results[i] = e.probeAll(ctx, t)
		}()
	}
	wg.Wait()
	var changed []string
	for i, t := range targets {
		ch, err := e.record(ctx, t, results[i], cfg, interval, now, maint[t.id])
		if err != nil {
			e.log.Error("status: record failed", "node", t.id, "err", err)
			continue
		}
		if ch != nil {
			e.publish(ch)
			changed = append(changed, t.id)
		}
	}
	e.refreshDerived(ctx, changed, maint, now)
	e.housekeeping(ctx, now)
	return len(targets), nil
}

func (e *Engine) record(ctx context.Context, t *target, ps []probed, cfg state.Config, interval time.Duration, now time.Time, inMaint bool) (*StatusChanged, error) {
	obs := state.Observation{Monitored: t.addr != "", PoweredOff: t.power == "off", Unhealthy: t.unhealthy}
	for _, p := range ps {
		obs.Checks = append(obs.Checks, p.check)
	}
	mem, _ := state.Step(t.mem, obs, cfg, now)
	parentDown, err := e.parentDown(ctx, t.host)
	if err != nil {
		return nil, err
	}
	view := state.Display(mem, inMaint, parentDown)
	next := now.Add(interval)
	if !t.hasRow {
		next = now.Add(jitter(t.id, interval))
	}
	for _, o := range t.over {
		if o.interval != nil && len(t.over) == 1 {
			next = now.Add(time.Duration(*o.interval) * time.Second)
		}
	}
	raw, _ := json.Marshal(mem)
	tx, err := e.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO node_status (node_id, memory, state, flags, reason, reason_detail, since, last_check_at, next_check_at, unhealthy, power)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10)
		ON CONFLICT (node_id) DO UPDATE SET memory=EXCLUDED.memory, state=EXCLUDED.state, flags=EXCLUDED.flags, reason=EXCLUDED.reason, reason_detail=EXCLUDED.reason_detail,
			since = CASE WHEN node_status.state IS DISTINCT FROM EXCLUDED.state THEN EXCLUDED.since ELSE node_status.since END,
			last_check_at=EXCLUDED.last_check_at, next_check_at=EXCLUDED.next_check_at`,
		t.id, raw, view.State, view.Flags, view.Reason, mem.Detail, now, next, t.unhealthy, t.power); err != nil {
		return nil, err
	}
	for _, p := range ps {
		var lat any
		if p.res.OK {
			lat = float64(p.res.Latency) / float64(time.Millisecond)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO check_results (node_id, kind, port, ok, latency_ms, reason, at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
			t.id, p.probe.Kind, p.probe.Port, p.res.OK, lat, p.res.Reason, now); err != nil {
			return nil, err
		}
	}
	ch, err := e.applyDisplay(ctx, tx, t.id, t.prevState, t.prevReason, view, mem.Detail, now)
	if err != nil {
		return nil, err
	}
	return ch, tx.Commit(ctx)
}

func (e *Engine) publish(c *StatusChanged) {
	if e.bus != nil && c != nil && c.From != c.To {
		e.bus.Publish(events.Event{Type: EventStatusChanged, At: c.At, Payload: *c})
	}
}

// applyDisplay keeps nodes.status/flags and the status_events history in step with what is shown. It returns the change to
// publish after the surrounding transaction commits (nil when nothing about the shown state or reason changed).
func (e *Engine) applyDisplay(ctx context.Context, tx pgx.Tx, id, prevState, prevReason string, v state.View, detail string, now time.Time) (*StatusChanged, error) {
	if _, err := tx.Exec(ctx, `UPDATE nodes SET status=$2, flags=$3 WHERE id=$1 AND (status IS DISTINCT FROM $2 OR flags IS DISTINCT FROM $3::text[])`, id, v.State, v.Flags); err != nil {
		return nil, err
	}
	if prevState == v.State && prevReason == v.Reason {
		return nil, nil
	}
	if _, err := tx.Exec(ctx, `UPDATE status_events SET ended_at=$2 WHERE node_id=$1 AND ended_at IS NULL`, id, now); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO status_events (node_id, state, flags, reason, detail, started_at) VALUES ($1,$2,$3,$4,$5,$6)`, id, v.State, v.Flags, v.Reason, detail, now); err != nil {
		return nil, err
	}
	from := prevState
	if from == "" {
		from = state.Unknown
	}
	return &StatusChanged{NodeID: id, From: from, To: v.State, Flags: v.Flags, Reason: v.Reason, At: now}, nil
}

func (e *Engine) parentDown(ctx context.Context, host string) (bool, error) {
	if host == "" {
		return false, nil
	}
	var confirmed string
	err := e.pool.QueryRow(ctx, `SELECT coalesce(memory->>'Confirmed','') FROM node_status WHERE node_id::text=$1`, host).Scan(&confirmed)
	if err == pgx.ErrNoRows {
		return false, nil
	}
	return confirmed == state.Offline, err
}

// recompute re-derives what is shown for one node from its stored memory (after its parent changed or a window started or ended).
func (e *Engine) recompute(ctx context.Context, id string, maint map[string]bool, now time.Time) {
	var raw []byte
	var prevState, prevReason, host, detail string
	err := e.pool.QueryRow(ctx, `SELECT s.memory, s.state, s.reason, s.reason_detail, coalesce(n.host_id::text,'') FROM node_status s JOIN nodes n ON n.id=s.node_id WHERE s.node_id::text=$1`, id).Scan(&raw, &prevState, &prevReason, &detail, &host)
	if err != nil {
		return
	}
	var mem state.Memory
	_ = json.Unmarshal(raw, &mem)
	pd, err := e.parentDown(ctx, host)
	if err != nil {
		return
	}
	view := state.Display(mem, maint[id], pd)
	tx, err := e.pool.Begin(ctx)
	if err != nil {
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE node_status SET state=$2, flags=$3, reason=$4, since = CASE WHEN state IS DISTINCT FROM $2 THEN $5 ELSE since END WHERE node_id::text=$1`, id, view.State, view.Flags, view.Reason, now); err != nil {
		return
	}
	ch, err := e.applyDisplay(ctx, tx, id, prevState, prevReason, view, detail, now)
	if err != nil || tx.Commit(ctx) != nil {
		return
	}
	e.publish(ch)
}

// refreshDerived updates the nodes whose shown state depends on something else: children of a node that changed, and nodes
// whose maintenance window just started or ended.
func (e *Engine) refreshDerived(ctx context.Context, changed []string, maint map[string]bool, now time.Time) {
	todo := map[string]bool{}
	if len(changed) > 0 {
		if rows, err := e.pool.Query(ctx, `SELECT id::text FROM nodes WHERE host_id::text = ANY($1) AND archived_at IS NULL`, changed); err == nil {
			for rows.Next() {
				var id string
				if rows.Scan(&id) == nil {
					todo[id] = true
				}
			}
			rows.Close()
		}
	}
	if rows, err := e.pool.Query(ctx, `SELECT node_id::text, state = 'maintenance' FROM node_status WHERE state = 'maintenance' OR node_id::text = ANY($1)`, keys(maint)); err == nil {
		for rows.Next() {
			var id string
			var in bool
			if rows.Scan(&id, &in) == nil && in != maint[id] {
				todo[id] = true
			}
		}
		rows.Close()
	}
	for id := range todo {
		e.recompute(ctx, id, maint, now)
	}
}

func keys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func (e *Engine) housekeeping(ctx context.Context, now time.Time) {
	if now.Sub(e.lastHK) < time.Hour {
		return
	}
	e.lastHK = now
	results, _ := e.settings.Int(ctx, "retention.check_results_days")
	evts, _ := e.settings.Int(ctx, "retention.status_events_days")
	_, _ = e.pool.Exec(ctx, `DELETE FROM check_results WHERE at < $1`, now.AddDate(0, 0, -results))
	_, _ = e.pool.Exec(ctx, `DELETE FROM status_events WHERE ended_at IS NOT NULL AND ended_at < $1`, now.AddDate(0, 0, -evts))
}

// SetPower records a hypervisor power state and asks for an immediate re-check (from node.power.changed).
func (e *Engine) SetPower(ctx context.Context, nodeID, power string) error {
	_, err := e.pool.Exec(ctx, `INSERT INTO node_status (node_id, power) VALUES ($1,$2) ON CONFLICT (node_id) DO UPDATE SET power=$2, next_check_at=now()`, nodeID, power)
	return err
}

// SetHealth records a connector health signal; an empty text means healthy (from node.health.reported).
func (e *Engine) SetHealth(ctx context.Context, nodeID string, healthy bool, reason string) error {
	text := ""
	if !healthy {
		text = reason
		if text == "" {
			text = "Unhealthy"
		}
	}
	_, err := e.pool.Exec(ctx, `INSERT INTO node_status (node_id, unhealthy) VALUES ($1,$2) ON CONFLICT (node_id) DO UPDATE SET unhealthy=$2, next_check_at=now()`, nodeID, text)
	return err
}

// Run checks continuously until ctx ends, and listens for power and health reports on the bus.
func (e *Engine) Run(ctx context.Context) {
	var sub *events.Subscription
	var in <-chan events.Event
	if e.bus != nil {
		sub = e.bus.Subscribe(256, EventPowerChanged, EventHealthReported)
		defer sub.Close()
		in = sub.C
	}
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-in:
			switch p := ev.Payload.(type) {
			case PowerChanged:
				_ = e.SetPower(ctx, p.NodeID, p.Power)
			case HealthReported:
				_ = e.SetHealth(ctx, p.NodeID, p.Healthy, p.Reason)
			}
		case <-tick.C:
			if _, err := e.Round(ctx); err != nil && ctx.Err() == nil {
				e.log.Error("status: round failed", "err", err)
			}
		}
	}
}

// activeMaintenance returns the nodes that are inside a maintenance window right now.
func (e *Engine) activeMaintenance(ctx context.Context, now time.Time, loc *time.Location) (map[string]bool, error) {
	rows, err := e.pool.Query(ctx, `SELECT scope_type, scope_value, kind, starts_at, ends_at, cron, coalesce(duration_minutes,0) FROM maintenance_windows WHERE ended_early_at IS NULL`)
	if err != nil {
		return nil, err
	}
	type win struct{ scopeType, scopeValue string }
	var active []win
	for rows.Next() {
		var w win
		var kind, cron string
		var starts, ends *time.Time
		var dur int
		if err := rows.Scan(&w.scopeType, &w.scopeValue, &kind, &starts, &ends, &cron, &dur); err != nil {
			rows.Close()
			return nil, err
		}
		on := false
		if kind == "once" {
			on = starts != nil && ends != nil && !now.Before(*starts) && now.Before(*ends)
		} else if spec, err := parseCron(cron); err == nil {
			on = spec.activeAt(now, time.Duration(dur)*time.Minute, loc)
		}
		if on {
			active = append(active, w)
		}
	}
	rows.Close()
	out := map[string]bool{}
	for _, w := range active {
		var q string
		switch w.scopeType {
		case "node":
			q = `SELECT id::text FROM nodes WHERE id::text=$1 AND archived_at IS NULL`
		case "tag":
			q = `SELECT id::text FROM nodes WHERE $1 = ANY(tags) AND archived_at IS NULL`
		default:
			q = `SELECT n.id::text FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE z.name=$1 AND n.archived_at IS NULL`
		}
		r, err := e.pool.Query(ctx, q, w.scopeValue)
		if err != nil {
			return nil, err
		}
		for r.Next() {
			var id string
			if r.Scan(&id) == nil {
				out[id] = true
			}
		}
		r.Close()
	}
	return out, nil
}
