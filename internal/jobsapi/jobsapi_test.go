package jobsapi_test

import (
	"context"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/jobsapi"
	"github.com/jooservices/network-management/internal/platform/apptest"
	"github.com/jooservices/network-management/internal/platform/jobs"
	"github.com/jooservices/network-management/internal/platform/retention"
)

type m = map[string]any

func setup(t *testing.T) *apptest.App {
	return apptest.New(t, func(api chi.Router, a *apptest.App) { jobsapi.New(a.Pool).Routes(api) })
}

func TestSchedulesRunNowAndToggle(t *testing.T) {
	app := setup(t)
	ctx := context.Background()
	if err := jobs.EnsureSchedule(ctx, app.Pool, jobs.Schedule{Name: "platform.retention", JobKind: "platform.retention", Every: 24 * time.Hour, Description: "Delete old rows"}); err != nil {
		t.Fatal(err)
	}
	o := app.Owner
	l := o.Get("/jobs/schedules")
	if l.Status != 200 || len(l.Body["items"].([]any)) != 1 || l.Body["items"].([]any)[0].(m)["every_seconds"].(float64) != 86400 {
		t.Fatalf("schedules: %d %s", l.Status, l.Raw)
	}
	if x := o.Write("PATCH", "/jobs/schedules/platform.retention", m{"enabled": false}); x.Status != 204 {
		t.Fatalf("disable: %d %s", x.Status, x.Raw)
	}
	if o.Get("/jobs/schedules").Body["items"].([]any)[0].(m)["enabled"] != false {
		t.Fatal("disabled")
	}
	if x := o.Write("PATCH", "/jobs/schedules/nope", m{"enabled": true}); x.Status != 404 {
		t.Fatalf("unknown: %d", x.Status)
	}
	if x := o.Write("PATCH", "/jobs/schedules/platform.retention", m{}); x.Status != 422 {
		t.Fatalf("needs enabled: %d", x.Status)
	}
	run := o.Write("POST", "/jobs/schedules/platform.retention/run", nil)
	if run.Status != 202 || run.Body["jobId"] == "" {
		t.Fatalf("run now: %d %s", run.Status, run.Raw)
	}
	if x := o.Write("POST", "/jobs/schedules/platform.retention/run", nil); x.Status != 409 || x.Code() != "job_in_progress" {
		t.Fatalf("second run while queued: %d %s", x.Status, x.Raw)
	}
	id := run.Body["jobId"].(string)
	if g := o.Get("/jobs/" + id); g.Status != 200 || g.Body["state"] != "queued" {
		t.Fatalf("job: %s", g.Raw)
	}
	if c := o.Write("POST", "/jobs/"+id+"/cancel", nil); c.Status != 202 {
		t.Fatalf("cancel: %d", c.Status)
	}
	if g := o.Get("/jobs/" + id); g.Body["state"] != "cancelled" {
		t.Fatalf("cancelled: %s", g.Raw)
	}
	if x := o.Write("POST", "/jobs/"+id+"/retry", nil); x.Status != 409 || x.Code() != "job_not_retryable" {
		t.Fatalf("a cancelled job is not retried: %d %s", x.Status, x.Raw)
	}
	entries, _, _ := audit.List(ctx, app.Pool, audit.Filter{ActionLike: "job."})
	if len(entries) < 3 {
		t.Fatalf("changes are audited: %d", len(entries))
	}
}

func TestFailedJobsListAndRetry(t *testing.T) {
	app := setup(t)
	ctx := context.Background()
	id, err := jobs.Enqueue(ctx, app.Pool, "demo", m{}, jobs.EnqueueOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := app.Pool.Exec(ctx, `UPDATE jobs SET state='dead', attempts=5, last_error='boom', finished_at=now() WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	o := app.Owner
	dead := o.Get("/jobs?state=dead")
	if len(dead.Body["items"].([]any)) != 1 || dead.Body["items"].([]any)[0].(m)["last_error"] != "boom" {
		t.Fatalf("dead list: %s", dead.Raw)
	}
	if got := o.Get("/jobs?state=queued").Body["items"].([]any); len(got) != 0 {
		t.Fatalf("filter: %v", got)
	}
	if x := o.Write("POST", "/jobs/"+id.String()+"/retry", nil); x.Status != 202 {
		t.Fatalf("retry: %d %s", x.Status, x.Raw)
	}
	if g := o.Get("/jobs/" + id.String()); g.Body["state"] != "queued" || g.Body["attempts"].(float64) != 0 {
		t.Fatalf("queued again: %s", g.Raw)
	}
	if x := o.Write("POST", "/jobs/00000000-0000-0000-0000-000000000000/retry", nil); x.Status != 404 {
		t.Fatalf("unknown: %d", x.Status)
	}
}

func TestOwnerOnly(t *testing.T) {
	app := setup(t)
	for _, who := range []*apptest.Client{app.User("Operator", "all"), app.User("Viewer", "all")} {
		if x := who.Get("/jobs/schedules"); x.Status != 403 {
			t.Fatalf("schedules: %d", x.Status)
		}
		if x := who.Get("/jobs"); x.Status != 403 {
			t.Fatalf("jobs: %d", x.Status)
		}
		if x := who.Write("POST", "/jobs/x/retry", nil); x.Status != 403 {
			t.Fatalf("retry: %d", x.Status)
		}
	}
}

func TestRetentionDeletesOldRowsInBatchesAndNeverTouchesTheAuditLog(t *testing.T) {
	app := setup(t)
	ctx := context.Background()
	app.Owner.Write("POST", "/jobs/x/cancel", nil) // writes nothing useful; makes sure the log has something from the owner's session
	before := countRows(t, app, "audit_events")
	if before == 0 {
		t.Fatal("expected audit rows from the sign-in")
	}
	if _, err := app.Pool.Exec(ctx, `INSERT INTO jobs (id, kind, state, finished_at, created_at)
		SELECT gen_random_uuid(), 'demo', 'succeeded', now() - interval '90 days', now() - interval '91 days' FROM generate_series(1, 5100)`); err != nil {
		t.Fatal(err)
	}
	if _, err := app.Pool.Exec(ctx, `INSERT INTO jobs (id, kind, state, finished_at) VALUES (gen_random_uuid(), 'demo', 'succeeded', now())`); err != nil {
		t.Fatal(err)
	}
	retention.RegisterBuiltins(app.Pool, 30)
	res := retention.RunAll(ctx, time.Now())
	var deleted int
	for _, r := range res {
		if r.Name == "jobs.history" {
			deleted = r.Deleted
		}
		if r.Error != "" {
			t.Fatalf("%s: %s", r.Name, r.Error)
		}
	}
	if deleted != 5100 {
		t.Fatalf("both batches of old history are deleted (5,000 + 100): %d", deleted)
	}
	if countRows(t, app, "jobs") != 1 {
		t.Fatalf("recent history stays: %d", countRows(t, app, "jobs"))
	}
	if countRows(t, app, "audit_events") < before {
		t.Fatal("the audit log must never be touched by retention")
	}
	for _, n := range retention.Names() {
		if n == "audit" || n == "audit_events" {
			t.Fatal("no retention handler may target the audit log")
		}
	}
}

func countRows(t *testing.T, app *apptest.App, table string) int {
	var n int
	if err := app.Pool.QueryRow(context.Background(), "SELECT count(*) FROM "+table).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}
