package jobs

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Schedule is a recurring job, stored in the database so it survives restarts and can be changed from the Jobs screen.
type Schedule struct {
	Name        string
	JobKind     string
	Payload     any
	Every       time.Duration
	Description string
}

// EnsureSchedule creates the schedule when it does not exist yet. It never overwrites a schedule an operator changed.
func EnsureSchedule(ctx context.Context, q Execer, s Schedule) error {
	if s.Every < time.Second {
		return fmt.Errorf("jobs: schedule %q must repeat at least every second", s.Name)
	}
	_, err := q.Exec(ctx, `INSERT INTO schedules (name, job_kind, payload, every_secs, description, next_run_at)
		VALUES ($1,$2,COALESCE($3::jsonb,'{}'::jsonb),$4::int,$5, now() + make_interval(secs => $4::int)) ON CONFLICT (name) DO NOTHING`,
		s.Name, s.JobKind, jsonOrNil(s.Payload), int(s.Every.Seconds()), s.Description)
	return err
}

// SetEnabled pauses or resumes a schedule.
func SetEnabled(ctx context.Context, q Execer, name string, enabled bool) error {
	_, err := q.Exec(ctx, `UPDATE schedules SET enabled=$2, next_run_at = CASE WHEN $2 THEN now() + make_interval(secs => every_secs) ELSE next_run_at END WHERE name=$1`, name, enabled)
	return err
}

// RunNow queues the schedule's job immediately without moving its next regular run.
func RunNow(ctx context.Context, pool *pgxpool.Pool, name, by string) (string, error) {
	var kind string
	var payload []byte
	if err := pool.QueryRow(ctx, `SELECT job_kind, payload FROM schedules WHERE name=$1`, name).Scan(&kind, &payload); err != nil {
		return "", fmt.Errorf("jobs: no schedule named %q", name)
	}
	id, err := Enqueue(ctx, pool, kind, rawJSON(payload), EnqueueOptions{CreatedBy: by})
	if err != nil {
		return "", err
	}
	// the schedule remembers this run as its last one, so "last result" on the Jobs page follows a manual run too
	if _, err := pool.Exec(ctx, `UPDATE schedules SET last_run_at=now(), last_job_id=$2 WHERE name=$1`, name, id); err != nil {
		return "", err
	}
	return id.String(), nil
}

// Scheduler turns due schedules into queued jobs. Run it in every instance; the database makes sure a schedule fires once.
type Scheduler struct {
	pool *pgxpool.Pool
	log  *slog.Logger
	tick time.Duration
}

// NewScheduler checks for due schedules every tick (default one second).
func NewScheduler(pool *pgxpool.Pool, log *slog.Logger, tick time.Duration) *Scheduler {
	if tick <= 0 {
		tick = time.Second
	}
	return &Scheduler{pool: pool, log: log, tick: tick}
}

// Run blocks until ctx is cancelled.
func (s *Scheduler) Run(ctx context.Context) {
	t := time.NewTicker(s.tick)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if n, err := s.fireDue(context.Background()); err != nil {
				s.log.Error("scheduler failed", "error", err.Error())
			} else if n > 0 {
				s.log.Debug("schedules fired", "count", n)
			}
		}
	}
}

func (s *Scheduler) fireDue(ctx context.Context) (int, error) {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	rows, err := tx.Query(ctx, `SELECT name, job_kind, payload FROM schedules WHERE enabled AND next_run_at <= now() ORDER BY next_run_at FOR UPDATE SKIP LOCKED`)
	if err != nil {
		return 0, err
	}
	type due struct {
		name, kind string
		payload    []byte
	}
	var list []due
	for rows.Next() {
		var d due
		if err := rows.Scan(&d.name, &d.kind, &d.payload); err != nil {
			rows.Close()
			return 0, err
		}
		list = append(list, d)
	}
	rows.Close()
	for _, d := range list {
		id, err := Enqueue(ctx, tx, d.kind, rawJSON(d.payload), EnqueueOptions{CreatedBy: "schedule:" + d.name})
		if err != nil {
			return 0, err
		}
		if _, err := tx.Exec(ctx, `UPDATE schedules SET last_run_at=now(), last_job_id=$2, next_run_at = now() + make_interval(secs => every_secs) WHERE name=$1`, d.name, id); err != nil {
			return 0, err
		}
	}
	return len(list), tx.Commit(ctx)
}
