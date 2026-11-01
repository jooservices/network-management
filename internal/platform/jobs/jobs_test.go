package jobs_test

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/platform/db/dbtest"
	"github.com/jooservices/network-management/internal/platform/jobs"
)

func newRunner(t *testing.T, o jobs.Options) (*jobs.Runner, *pgxpool.Pool) {
	t.Helper()
	pool := dbtest.Pool(t)
	if o.Poll == 0 {
		o.Poll = 10 * time.Millisecond
	}
	if o.Backoff == 0 {
		o.Backoff = 10 * time.Millisecond
	}
	return jobs.NewRunner(pool, slog.New(slog.NewJSONHandler(io.Discard, nil)), o), pool
}

func state(t *testing.T, pool *pgxpool.Pool, id uuid.UUID) (string, int, string) {
	t.Helper()
	var s, e string
	var a int
	if err := pool.QueryRow(context.Background(), "SELECT state, attempts, last_error FROM jobs WHERE id=$1", id).Scan(&s, &a, &e); err != nil {
		t.Fatal(err)
	}
	return s, a, e
}

func waitState(t *testing.T, pool *pgxpool.Pool, id uuid.UUID, want string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if s, _, _ := state(t, pool, id); s == want {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	s, a, e := state(t, pool, id)
	t.Fatalf("job never reached %s: now %s after %d attempts (%s)", want, s, a, e)
}

func start(t *testing.T, r *jobs.Runner) context.CancelFunc {
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { _ = r.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return cancel
}

func TestJobRunsAndReportsProgress(t *testing.T) {
	r, pool := newRunner(t, jobs.Options{})
	var got string
	r.Register("echo", func(ctx context.Context, j jobs.Job, p jobs.Progress) error {
		got = string(j.Payload)
		p.Set(50, "half way")
		return nil
	})
	id, err := jobs.Enqueue(context.Background(), pool, "echo", map[string]string{"a": "b"}, jobs.EnqueueOptions{})
	if err != nil {
		t.Fatal(err)
	}
	start(t, r)
	waitState(t, pool, id, "succeeded")
	var pct int
	_ = pool.QueryRow(context.Background(), "SELECT progress_pct FROM jobs WHERE id=$1", id).Scan(&pct)
	if got != `{"a": "b"}` || pct != 100 {
		t.Fatalf("payload %q progress %d", got, pct)
	}
}

func TestFailedJobRetriesThenSucceeds(t *testing.T) {
	r, pool := newRunner(t, jobs.Options{})
	var n atomic.Int32
	r.Register("flaky", func(context.Context, jobs.Job, jobs.Progress) error {
		if n.Add(1) < 3 {
			return errors.New("not yet")
		}
		return nil
	})
	id, _ := jobs.Enqueue(context.Background(), pool, "flaky", nil, jobs.EnqueueOptions{MaxAttempts: 5})
	start(t, r)
	waitState(t, pool, id, "succeeded")
	if _, a, _ := state(t, pool, id); a != 3 {
		t.Fatalf("want 3 attempts, got %d", a)
	}
}

func TestJobDiesAfterMaxAttemptsAndOnPermanentError(t *testing.T) {
	r, pool := newRunner(t, jobs.Options{})
	r.Register("bad", func(context.Context, jobs.Job, jobs.Progress) error { return errors.New("always") })
	r.Register("fatal", func(context.Context, jobs.Job, jobs.Progress) error { return jobs.ErrPermanent })
	a, _ := jobs.Enqueue(context.Background(), pool, "bad", nil, jobs.EnqueueOptions{MaxAttempts: 2})
	b, _ := jobs.Enqueue(context.Background(), pool, "fatal", nil, jobs.EnqueueOptions{MaxAttempts: 5})
	c, _ := jobs.Enqueue(context.Background(), pool, "nobody-handles-this", nil, jobs.EnqueueOptions{})
	start(t, r)
	waitState(t, pool, a, "dead")
	waitState(t, pool, b, "dead")
	waitState(t, pool, c, "dead")
	if _, att, _ := state(t, pool, a); att != 2 {
		t.Fatalf("max attempts not honoured: %d", att)
	}
	if _, att, _ := state(t, pool, b); att != 1 {
		t.Fatalf("permanent error must not retry: %d", att)
	}
}

func TestEachJobRunsExactlyOnceAcrossWorkers(t *testing.T) {
	pool := dbtest.Pool(t)
	var mu sync.Mutex
	seen := map[string]int{}
	h := func(ctx context.Context, j jobs.Job, p jobs.Progress) error {
		mu.Lock()
		seen[j.ID.String()]++
		mu.Unlock()
		time.Sleep(5 * time.Millisecond)
		return nil
	}
	log := slog.New(slog.NewJSONHandler(io.Discard, nil))
	var ids []uuid.UUID
	for i := 0; i < 40; i++ {
		id, _ := jobs.Enqueue(context.Background(), pool, "once", nil, jobs.EnqueueOptions{})
		ids = append(ids, id)
	}
	for w := 0; w < 3; w++ {
		r := jobs.NewRunner(pool, log, jobs.Options{Concurrency: 4, Poll: 5 * time.Millisecond})
		r.Register("once", h)
		start(t, r)
	}
	for _, id := range ids {
		waitState(t, pool, id, "succeeded")
	}
	mu.Lock()
	defer mu.Unlock()
	for id, n := range seen {
		if n != 1 {
			t.Fatalf("job %s ran %d times", id, n)
		}
	}
	if len(seen) != 40 {
		t.Fatalf("only %d of 40 jobs ran", len(seen))
	}
}

func TestExpiredLeaseReturnsJobToQueue(t *testing.T) {
	r, pool := newRunner(t, jobs.Options{LeaseTTL: 60 * time.Millisecond})
	var n atomic.Int32
	r.Register("lost", func(context.Context, jobs.Job, jobs.Progress) error { n.Add(1); return nil })
	id, _ := jobs.Enqueue(context.Background(), pool, "lost", nil, jobs.EnqueueOptions{MaxAttempts: 3})
	// simulate a worker that claimed the job and died
	_, err := pool.Exec(context.Background(), "UPDATE jobs SET state='running', attempts=1, lease_owner='dead-worker', lease_until=now()-interval '1 second' WHERE id=$1", id)
	if err != nil {
		t.Fatal(err)
	}
	start(t, r)
	waitState(t, pool, id, "succeeded")
	if _, a, _ := state(t, pool, id); a != 2 || n.Load() != 1 {
		t.Fatalf("attempts %d handler runs %d", a, n.Load())
	}
}

func TestCancelQueuedAndRunningJobs(t *testing.T) {
	r, pool := newRunner(t, jobs.Options{LeaseTTL: 90 * time.Millisecond})
	running := make(chan struct{})
	r.Register("long", func(ctx context.Context, j jobs.Job, p jobs.Progress) error {
		close(running)
		<-ctx.Done()
		return ctx.Err()
	})
	queued, _ := jobs.Enqueue(context.Background(), pool, "long", nil, jobs.EnqueueOptions{RunAt: time.Now().Add(time.Hour)})
	if err := jobs.Cancel(context.Background(), pool, queued); err != nil {
		t.Fatal(err)
	}
	waitState(t, pool, queued, "cancelled")
	id, _ := jobs.Enqueue(context.Background(), pool, "long", nil, jobs.EnqueueOptions{})
	start(t, r)
	<-running
	if err := jobs.Cancel(context.Background(), pool, id); err != nil {
		t.Fatal(err)
	}
	waitState(t, pool, id, "cancelled")
}

func TestGracefulShutdownWaitsForRunningJob(t *testing.T) {
	r, pool := newRunner(t, jobs.Options{Grace: 3 * time.Second})
	started := make(chan struct{})
	r.Register("slow", func(ctx context.Context, j jobs.Job, p jobs.Progress) error {
		close(started)
		time.Sleep(300 * time.Millisecond)
		return nil
	})
	id, _ := jobs.Enqueue(context.Background(), pool, "slow", nil, jobs.EnqueueOptions{})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- r.Run(ctx) }()
	<-started
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("run must return cleanly: %v", err)
	}
	if s, _, _ := state(t, pool, id); s != "succeeded" {
		t.Fatalf("running job must finish before shutdown, state %s", s)
	}
}

func TestPanicInHandlerIsAFailureNotACrash(t *testing.T) {
	r, pool := newRunner(t, jobs.Options{})
	r.Register("boom", func(context.Context, jobs.Job, jobs.Progress) error { panic("oops") })
	id, _ := jobs.Enqueue(context.Background(), pool, "boom", nil, jobs.EnqueueOptions{MaxAttempts: 1})
	start(t, r)
	waitState(t, pool, id, "dead")
	if _, _, e := state(t, pool, id); e == "" {
		t.Fatal("the error must be recorded")
	}
}
