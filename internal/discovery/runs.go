package discovery

import (
	"context"
	"encoding/json"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
)

const runCols = `r.id::text, coalesce(r.target_id::text,''), r.state, r.trigger, r.started_at, r.finished_at,
	r.hosts_alive, r.hosts_new, r.hosts_updated, r.hosts_queued, r.hosts_unrecognised, r.hosts_ignored, r.hosts_errors,
	r.warnings, r.error, r.created_at`

func scanRun(row pgx.Row) (*Run, error) {
	rn := &Run{}
	err := row.Scan(&rn.ID, &rn.TargetID, &rn.State, &rn.Trigger, &rn.StartedAt, &rn.FinishedAt,
		&rn.HostsAlive, &rn.HostsNew, &rn.HostsUpdated, &rn.HostsQueued, &rn.HostsUnrecognised, &rn.HostsIgnored, &rn.HostsErrors,
		&rn.Warnings, &rn.Error, &rn.CreatedAt)
	if err != nil {
		return nil, err
	}
	rn.Warnings = strSlice(rn.Warnings)
	if rn.StartedAt != nil && rn.FinishedAt != nil {
		sec := int64(rn.FinishedAt.Sub(*rn.StartedAt).Seconds())
		if sec < 0 {
			sec = 0
		}
		rn.DurationSeconds = &sec
	}
	return rn, nil
}

func (s *Service) loadRun(ctx context.Context, id string) (*Run, string, error) {
	if _, err := uuid.Parse(id); err != nil {
		return nil, "", apierr.NotFound
	}
	var zone string
	row := s.pool.QueryRow(ctx, `SELECT `+runCols+`, coalesce(z.name,'')
		FROM discovery_runs r
		LEFT JOIN discovery_targets t ON t.id=r.target_id
		LEFT JOIN zones z ON z.id=t.zone_id
		WHERE r.id=$1`, id)
	rn := &Run{}
	err := row.Scan(&rn.ID, &rn.TargetID, &rn.State, &rn.Trigger, &rn.StartedAt, &rn.FinishedAt,
		&rn.HostsAlive, &rn.HostsNew, &rn.HostsUpdated, &rn.HostsQueued, &rn.HostsUnrecognised, &rn.HostsIgnored, &rn.HostsErrors,
		&rn.Warnings, &rn.Error, &rn.CreatedAt, &zone)
	if isNoRows(err) {
		return nil, "", apierr.NotFound
	}
	if err != nil {
		return nil, "", err
	}
	rn.Warnings = strSlice(rn.Warnings)
	if rn.StartedAt != nil && rn.FinishedAt != nil {
		sec := int64(rn.FinishedAt.Sub(*rn.StartedAt).Seconds())
		if sec < 0 {
			sec = 0
		}
		rn.DurationSeconds = &sec
	}
	return rn, zone, nil
}

func (s *Service) allowRun(p *identity.Principal, zone, perm string) error {
	if zone == "" {
		if p == nil {
			return apierr.NotFound
		}
		for _, g := range p.Grants {
			if g.Permissions[perm] {
				return nil
			}
		}
		return apierr.Forbidden
	}
	return s.allow(p, zone, perm)
}

// GetRun returns one run when the caller may read its zone.
func (s *Service) GetRun(ctx context.Context, p *identity.Principal, id string) (*Run, error) {
	rn, zone, err := s.loadRun(ctx, id)
	if err != nil {
		return nil, err
	}
	if err := s.allowRun(p, zone, "discovery.read"); err != nil {
		return nil, err
	}
	return rn, nil
}

// ListRuns returns the runs of one target, newest first.
func (s *Service) ListRuns(ctx context.Context, p *identity.Principal, targetID string) ([]Run, error) {
	if _, err := s.GetTarget(ctx, p, targetID); err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `SELECT `+runCols+` FROM discovery_runs r WHERE r.target_id=$1 ORDER BY r.created_at DESC LIMIT 100`, targetID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Run{}
	for rows.Next() {
		rn, err := scanRun(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *rn)
	}
	return out, rows.Err()
}

// ListHostOutcomes returns the per-host results of a run.
func (s *Service) ListHostOutcomes(ctx context.Context, p *identity.Principal, runID string) ([]HostOutcome, error) {
	if _, err := s.GetRun(ctx, p, runID); err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, `SELECT ip, mac, outcome, error_code, coalesce(node_id::text,''), detail
		FROM discovery_host_outcomes WHERE run_id=$1 ORDER BY ip`, runID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []HostOutcome{}
	for rows.Next() {
		var h HostOutcome
		var raw []byte
		if err := rows.Scan(&h.IP, &h.MAC, &h.Outcome, &h.ErrorCode, &h.NodeID, &raw); err != nil {
			return nil, err
		}
		h.Detail = map[string]any{}
		_ = json.Unmarshal(raw, &h.Detail)
		out = append(out, h)
	}
	return out, rows.Err()
}

func triggerOf(p *identity.Principal) string {
	if p == nil {
		return "schedule"
	}
	if p.TokenID != "" {
		return "token:" + p.TokenID
	}
	if p.UserID != "" {
		return p.UserID
	}
	return "schedule"
}

// StartRun begins a scan. A second start while one is active returns 409 run_in_progress.
// manual reports whether a person asked for it (those are audited; a schedule tick is not).
func (s *Service) StartRun(ctx context.Context, p *identity.Principal, targetID, trigger string, manual bool) (*Run, error) {
	t, err := s.loadTarget(ctx, targetID)
	if err != nil {
		return nil, err
	}
	if manual {
		if err := s.allow(p, t.Zone, "discovery.run"); err != nil {
			return nil, err
		}
	}
	if trigger == "" {
		trigger = triggerOf(p)
	}
	id, err := uuid.NewV7()
	if err != nil {
		return nil, err
	}
	now := s.now().UTC()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT id FROM discovery_targets WHERE id=$1 FOR UPDATE`, targetID); err != nil {
		return nil, err
	}
	_, err = tx.Exec(ctx, `INSERT INTO discovery_runs (id, target_id, state, trigger, started_at) VALUES ($1,$2,'running',$3,$4)`, id, targetID, trigger, now)
	if c := uniqueViolation(err); c == "discovery_runs_one_active" {
		return nil, apierr.Conflict("run_in_progress", "A scan is already running", "This target already has a scan running. Wait for it to finish or cancel it.")
	}
	if err != nil {
		return nil, err
	}
	if manual {
		if err := s.record(ctx, tx, p, "discovery.run.started", "discovery_run", id.String(), t.Name, map[string]any{"target_id": targetID, "trigger": trigger}); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	go s.execute(id.String())
	rn, _, err := s.loadRun(ctx, id.String())
	return rn, err
}

// CancelRun asks the running scan to stop. The run ends as cancelled with the counts reached so far.
func (s *Service) CancelRun(ctx context.Context, p *identity.Principal, id string) (*Run, error) {
	rn, zone, err := s.loadRun(ctx, id)
	if err != nil {
		return nil, err
	}
	if err := s.allowRun(p, zone, "discovery.run"); err != nil {
		return nil, err
	}
	if rn.State != "running" && rn.State != "queued" {
		return nil, apierr.Conflict("run_not_running", "The scan is not running", "Only a running scan can be cancelled.")
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE discovery_runs SET cancel_requested=true WHERE id=$1 AND state IN ('queued','running')`, id); err != nil {
		return nil, err
	}
	if err := s.record(ctx, tx, p, "discovery.run.cancelled", "discovery_run", id, rn.TargetID, map[string]any{"target_id": rn.TargetID}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.mu.Lock()
	cancel := s.cancel[id]
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		cur, _, err := s.loadRun(ctx, id)
		if err != nil {
			return nil, err
		}
		if cur.State != "running" && cur.State != "queued" {
			return cur, nil
		}
		time.Sleep(20 * time.Millisecond)
	}
	cur, _, err := s.loadRun(ctx, id)
	return cur, err
}

type counts struct {
	alive, neu, updated, queued, unrecognised, ignored, errors int
}

func (s *Service) finish(ctx context.Context, id, state string, c counts, extra []string, errText string) {
	if extra == nil {
		extra = []string{}
	}
	now := s.now().UTC()
	tag, err := s.pool.Exec(ctx, `UPDATE discovery_runs SET state=$2, finished_at=$3,
		hosts_alive=$4, hosts_new=$5, hosts_updated=$6, hosts_queued=$7, hosts_unrecognised=$8, hosts_ignored=$9, hosts_errors=$10,
		warnings = warnings || $11::text[], error=$12
		WHERE id=$1 AND state IN ('queued','running')`,
		id, state, now, c.alive, c.neu, c.updated, c.queued, c.unrecognised, c.ignored, c.errors, extra, errText)
	if err != nil || tag.RowsAffected() == 0 {
		return
	}
	s.publish("discovery.run.progress", map[string]any{
		"run_id": id, "state": state, "done": true,
		"hosts_alive": c.alive, "hosts_new": c.neu, "hosts_updated": c.updated,
		"hosts_queued": c.queued, "hosts_unrecognised": c.unrecognised, "hosts_ignored": c.ignored, "hosts_errors": c.errors,
	})
}

func (s *Service) flushCounts(ctx context.Context, id string, c counts) {
	_, _ = s.pool.Exec(ctx, `UPDATE discovery_runs SET hosts_alive=$2, hosts_new=$3, hosts_updated=$4, hosts_queued=$5,
		hosts_unrecognised=$6, hosts_ignored=$7, hosts_errors=$8 WHERE id=$1 AND state IN ('queued','running')`,
		id, c.alive, c.neu, c.updated, c.queued, c.unrecognised, c.ignored, c.errors)
}

func (s *Service) progress(id, targetID string, c counts) {
	s.publish("discovery.run.progress", map[string]any{
		"run_id": id, "target_id": targetID, "done": false,
		"hosts_alive": c.alive, "hosts_new": c.neu, "hosts_updated": c.updated,
		"hosts_queued": c.queued, "hosts_unrecognised": c.unrecognised, "hosts_ignored": c.ignored, "hosts_errors": c.errors,
	})
}

func (s *Service) stillActive(ctx context.Context, id string) bool {
	var state string
	if err := s.pool.QueryRow(ctx, `SELECT state FROM discovery_runs WHERE id=$1`, id).Scan(&state); err != nil {
		return false
	}
	return state == "running" || state == "queued"
}

func (s *Service) cancelRequested(ctx context.Context, id string) bool {
	var on bool
	_ = s.pool.QueryRow(ctx, `SELECT cancel_requested FROM discovery_runs WHERE id=$1`, id).Scan(&on)
	return on
}

// Interrupt marks every scan that was still running as interrupted. Call it once when the process starts.
func (s *Service) Interrupt(ctx context.Context) error {
	msg := "Interrupted by a restart at " + s.now().UTC().Format(time.RFC3339)
	_, err := s.pool.Exec(ctx, `UPDATE discovery_runs SET state='interrupted', finished_at=$1, warnings = warnings || $2::text[]
		WHERE state IN ('queued','running')`, s.now().UTC(), []string{msg})
	return err
}

func (s *Service) noteSkip(ctx context.Context, targetID string) {
	_, _ = s.pool.Exec(ctx, `UPDATE discovery_runs SET warnings = warnings || $2::text[]
		WHERE target_id=$1 AND state IN ('queued','running')`, targetID, []string{"Schedule tick skipped because a run is already in progress."})
}
