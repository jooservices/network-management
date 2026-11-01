package jobs_test

import (
	"context"
	"io"
	"log/slog"
	"testing"
	"time"

	"github.com/jooservices/network-management/internal/platform/db/dbtest"
	"github.com/jooservices/network-management/internal/platform/jobs"
)

func TestScheduleFiresRepeatedlyAndCanBePaused(t *testing.T) {
	pool := dbtest.Pool(t)
	ctx := context.Background()
	if err := jobs.EnsureSchedule(ctx, pool, jobs.Schedule{Name: "tick", JobKind: "noop", Every: time.Second, Description: "test"}); err != nil {
		t.Fatal(err)
	}
	// make it due now
	_, _ = pool.Exec(ctx, "UPDATE schedules SET next_run_at = now() WHERE name='tick'")
	sch := jobs.NewScheduler(pool, slog.New(slog.NewJSONHandler(io.Discard, nil)), 20*time.Millisecond)
	cctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() { sch.Run(cctx); close(done) }()
	time.Sleep(300 * time.Millisecond)
	var n int
	_ = pool.QueryRow(ctx, "SELECT count(*) FROM jobs WHERE kind='noop'").Scan(&n)
	if n != 1 {
		t.Fatalf("schedule must fire once per period, got %d jobs", n)
	}
	if err := jobs.SetEnabled(ctx, pool, "tick", false); err != nil {
		t.Fatal(err)
	}
	_, _ = pool.Exec(ctx, "UPDATE schedules SET next_run_at = now() WHERE name='tick'")
	time.Sleep(200 * time.Millisecond)
	_ = pool.QueryRow(ctx, "SELECT count(*) FROM jobs WHERE kind='noop'").Scan(&n)
	cancel()
	<-done
	if n != 1 {
		t.Fatalf("a paused schedule must not fire, got %d jobs", n)
	}
}

func TestEnsureScheduleKeepsOperatorChangesAndRunNow(t *testing.T) {
	pool := dbtest.Pool(t)
	ctx := context.Background()
	s := jobs.Schedule{Name: "keep", JobKind: "noop", Every: time.Minute}
	if err := jobs.EnsureSchedule(ctx, pool, s); err != nil {
		t.Fatal(err)
	}
	_, _ = pool.Exec(ctx, "UPDATE schedules SET every_secs=600 WHERE name='keep'")
	if err := jobs.EnsureSchedule(ctx, pool, s); err != nil {
		t.Fatal(err)
	}
	var every int
	_ = pool.QueryRow(ctx, "SELECT every_secs FROM schedules WHERE name='keep'").Scan(&every)
	if every != 600 {
		t.Fatalf("EnsureSchedule must not overwrite: %d", every)
	}
	id, err := jobs.RunNow(ctx, pool, "keep", "tester")
	if err != nil {
		t.Fatal(err)
	}
	var last string
	_ = pool.QueryRow(ctx, "SELECT coalesce(last_job_id::text,'') FROM schedules WHERE name='keep'").Scan(&last)
	if last != id {
		t.Fatalf("a manual run must become the schedule's last job: %q != %q", last, id)
	}
	if _, err := jobs.RunNow(ctx, pool, "missing", "tester"); err == nil {
		t.Fatal("unknown schedule must be an error")
	}
	if err := jobs.EnsureSchedule(ctx, pool, jobs.Schedule{Name: "x", JobKind: "noop", Every: time.Millisecond}); err == nil {
		t.Fatal("sub-second schedule must be refused")
	}
}

func TestSchedulersOnTwoInstancesFireOnce(t *testing.T) {
	pool := dbtest.Pool(t)
	ctx := context.Background()
	_ = jobs.EnsureSchedule(ctx, pool, jobs.Schedule{Name: "dup", JobKind: "once", Every: time.Hour})
	_, _ = pool.Exec(ctx, "UPDATE schedules SET next_run_at = now() WHERE name='dup'")
	cctx, cancel := context.WithCancel(ctx)
	defer cancel()
	for i := 0; i < 3; i++ {
		go jobs.NewScheduler(pool, slog.New(slog.NewJSONHandler(io.Discard, nil)), 10*time.Millisecond).Run(cctx)
	}
	time.Sleep(300 * time.Millisecond)
	var n int
	_ = pool.QueryRow(ctx, "SELECT count(*) FROM jobs WHERE kind='once'").Scan(&n)
	if n != 1 {
		t.Fatalf("three schedulers must still fire once, got %d", n)
	}
}
