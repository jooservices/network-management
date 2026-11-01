// Package jobs is the PostgreSQL job queue: durable background work with leases, retries, progress and graceful shutdown.
//
// A job survives a restart: a worker claims it with a lease and keeps extending it; if the worker dies the lease expires and the
// job goes back to the queue. Handlers must therefore be safe to run twice.
package jobs

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Execer is satisfied by a pool and by a transaction, so a job can be queued in the same transaction as the change that needs it.
type Execer interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// Job is what a handler receives.
type Job struct {
	ID          uuid.UUID
	Kind        string
	Payload     json.RawMessage
	Attempt     int
	MaxAttempts int
}

// Progress lets a handler report how far it is.
type Progress interface {
	Set(pct int, msg string)
}

// Handler does the work. Return nil for success; an error makes the job retry or, after the last attempt, die.
// Return ErrPermanent (wrapped) to give up at once.
type Handler func(ctx context.Context, j Job, p Progress) error

// ErrPermanent marks a failure that retrying cannot fix.
var ErrPermanent = errors.New("jobs: permanent failure")

// EnqueueOptions tunes a new job.
type EnqueueOptions struct {
	RunAt       time.Time
	MaxAttempts int
	Priority    int
	CreatedBy   string
}

// Options configures a Runner.
type Options struct {
	Concurrency int           // jobs at the same time, default 4
	Poll        time.Duration // how often an idle worker looks for work, default 1s
	LeaseTTL    time.Duration // how long a claim lasts without a heartbeat, default 30s
	Backoff     time.Duration // base delay between attempts (grows with the square of the attempt), default 5s
	Grace       time.Duration // how long Run waits for running jobs on shutdown, default 30s
}

// Runner claims and runs jobs.
type Runner struct {
	pool     *pgxpool.Pool
	log      *slog.Logger
	opt      Options
	owner    string
	mu       sync.RWMutex
	handlers map[string]Handler
}

// NewRunner returns a runner. Register handlers before calling Run.
func NewRunner(pool *pgxpool.Pool, log *slog.Logger, opt Options) *Runner {
	if opt.Concurrency < 1 {
		opt.Concurrency = 4
	}
	if opt.Poll <= 0 {
		opt.Poll = time.Second
	}
	if opt.LeaseTTL <= 0 {
		opt.LeaseTTL = 30 * time.Second
	}
	if opt.Backoff <= 0 {
		opt.Backoff = 5 * time.Second
	}
	if opt.Grace <= 0 {
		opt.Grace = 30 * time.Second
	}
	return &Runner{pool: pool, log: log, opt: opt, owner: "w-" + uuid.NewString()[:8], handlers: map[string]Handler{}}
}

// Register sets the handler for a job kind.
func (r *Runner) Register(kind string, h Handler) {
	r.mu.Lock()
	r.handlers[kind] = h
	r.mu.Unlock()
}

// Enqueue adds a job and returns its id.
func Enqueue(ctx context.Context, q Execer, kind string, payload any, o EnqueueOptions) (uuid.UUID, error) {
	b, err := json.Marshal(payload)
	if err != nil {
		return uuid.Nil, fmt.Errorf("jobs: payload: %w", err)
	}
	if o.MaxAttempts < 1 {
		o.MaxAttempts = 3
	}
	if o.RunAt.IsZero() {
		o.RunAt = time.Now()
	}
	id, _ := uuid.NewV7()
	_, err = q.Exec(ctx, `INSERT INTO jobs (id, kind, payload, max_attempts, priority, run_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
		id, kind, b, o.MaxAttempts, o.Priority, o.RunAt, o.CreatedBy)
	return id, err
}

// Cancel asks a job to stop. A queued job is cancelled at once; a running one sees its context cancelled at the next heartbeat.
func Cancel(ctx context.Context, q Execer, id uuid.UUID) error {
	_, err := q.Exec(ctx, `UPDATE jobs SET cancel_requested = true, state = CASE WHEN state = 'queued' THEN 'cancelled' ELSE state END,
		finished_at = CASE WHEN state = 'queued' THEN now() ELSE finished_at END WHERE id = $1 AND state IN ('queued','running')`, id)
	return err
}

// Run works until ctx is cancelled, then stops claiming, waits up to Grace for running jobs and returns.
func (r *Runner) Run(ctx context.Context) error {
	var wg sync.WaitGroup
	jobCtx, cancelJobs := context.WithCancel(context.Background())
	defer cancelJobs()
	for i := 0; i < r.opt.Concurrency; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); r.worker(ctx, jobCtx) }()
	}
	wg.Add(1)
	go func() { defer wg.Done(); r.reaper(ctx) }()
	<-ctx.Done()
	done := make(chan struct{})
	go func() { wg.Wait(); close(done) }()
	select {
	case <-done:
		return nil
	case <-time.After(r.opt.Grace):
		cancelJobs()
		<-done
		return fmt.Errorf("jobs: running jobs did not finish within %s; their leases will expire and they will be retried", r.opt.Grace)
	}
}

func (r *Runner) worker(stop, jobCtx context.Context) {
	for stop.Err() == nil {
		j, ok, err := r.claim(context.Background())
		if err != nil {
			r.log.Error("job claim failed", "error", err.Error())
		}
		if !ok {
			select {
			case <-stop.Done():
				return
			case <-time.After(r.opt.Poll):
			}
			continue
		}
		r.execute(jobCtx, j)
	}
}

func (r *Runner) claim(ctx context.Context) (Job, bool, error) {
	var j Job
	err := r.pool.QueryRow(ctx, `UPDATE jobs SET state='running', attempts = attempts+1, lease_owner=$1, lease_until=now()+make_interval(secs => $2),
		started_at = COALESCE(started_at, now())
		WHERE id = (SELECT id FROM jobs WHERE state='queued' AND run_at <= now() AND NOT cancel_requested ORDER BY priority DESC, run_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
		RETURNING id, kind, payload, attempts, max_attempts`, r.owner, r.opt.LeaseTTL.Seconds()).Scan(&j.ID, &j.Kind, &j.Payload, &j.Attempt, &j.MaxAttempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return j, false, nil
	}
	return j, err == nil, err
}

type progress struct {
	r  *Runner
	id uuid.UUID
}

func (p progress) Set(pct int, msg string) {
	pct = int(math.Max(0, math.Min(100, float64(pct))))
	_, _ = p.r.pool.Exec(context.Background(), `UPDATE jobs SET progress_pct=$2, progress_msg=$3 WHERE id=$1`, p.id, pct, msg)
}

func (r *Runner) execute(parent context.Context, j Job) {
	r.mu.RLock()
	h := r.handlers[j.Kind]
	r.mu.RUnlock()
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	hb := make(chan struct{})
	go func() { // heartbeat: extend the lease and watch for a cancel request
		t := time.NewTicker(r.opt.LeaseTTL / 3)
		defer t.Stop()
		for {
			select {
			case <-hb:
				return
			case <-t.C:
				var cancelReq bool
				if err := r.pool.QueryRow(context.Background(), `UPDATE jobs SET lease_until=now()+make_interval(secs => $2) WHERE id=$1 AND lease_owner=$3 RETURNING cancel_requested`,
					j.ID, r.opt.LeaseTTL.Seconds(), r.owner).Scan(&cancelReq); err == nil && cancelReq {
					cancel()
				}
			}
		}
	}()
	var err error
	if h == nil {
		err = fmt.Errorf("%w: no handler for kind %q", ErrPermanent, j.Kind)
	} else {
		func() {
			defer func() {
				if rec := recover(); rec != nil {
					err = fmt.Errorf("handler panicked: %v", rec)
				}
			}()
			err = h(ctx, j, progress{r, j.ID})
		}()
	}
	close(hb)
	r.finish(j, err, ctx.Err() != nil && errors.Is(err, context.Canceled))
}

func (r *Runner) finish(j Job, err error, cancelled bool) {
	ctx := context.Background()
	switch {
	case err == nil:
		_, _ = r.pool.Exec(ctx, `UPDATE jobs SET state='succeeded', progress_pct=100, finished_at=now(), lease_owner=NULL, lease_until=NULL, last_error='' WHERE id=$1`, j.ID)
	case cancelled:
		_, _ = r.pool.Exec(ctx, `UPDATE jobs SET state='cancelled', finished_at=now(), lease_owner=NULL, lease_until=NULL WHERE id=$1`, j.ID)
	case errors.Is(err, ErrPermanent) || j.Attempt >= j.MaxAttempts:
		_, _ = r.pool.Exec(ctx, `UPDATE jobs SET state='dead', finished_at=now(), lease_owner=NULL, lease_until=NULL, last_error=$2 WHERE id=$1`, j.ID, clip(err.Error()))
		r.log.Warn("job gave up", "kind", j.Kind, "job_id", j.ID.String(), "attempts", j.Attempt)
	default:
		delay := time.Duration(j.Attempt*j.Attempt) * r.opt.Backoff
		_, _ = r.pool.Exec(ctx, `UPDATE jobs SET state='queued', run_at=now()+make_interval(secs => $3), lease_owner=NULL, lease_until=NULL, last_error=$2 WHERE id=$1`, j.ID, clip(err.Error()), delay.Seconds())
	}
}

func clip(s string) string {
	if len(s) > 1000 {
		return s[:1000]
	}
	return s
}

// reaper puts jobs back in the queue when their worker died (the lease expired).
func (r *Runner) reaper(ctx context.Context) {
	t := time.NewTicker(r.opt.LeaseTTL / 2)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			tag, err := r.pool.Exec(context.Background(), `UPDATE jobs SET state = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
				lease_owner=NULL, lease_until=NULL, last_error = 'worker lost the lease', finished_at = CASE WHEN attempts >= max_attempts THEN now() ELSE NULL END
				WHERE state='running' AND lease_until < now()`)
			if err == nil && tag.RowsAffected() > 0 {
				r.log.Warn("expired job leases returned to the queue", "count", tag.RowsAffected())
			}
		}
	}
}

type rawJSON []byte

func (r rawJSON) MarshalJSON() ([]byte, error) {
	if len(r) == 0 {
		return []byte("{}"), nil
	}
	return r, nil
}

func jsonOrNil(v any) any {
	if v == nil {
		return nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return string(b)
}
