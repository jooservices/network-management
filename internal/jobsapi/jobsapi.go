// Package jobsapi is the HTTP side of background jobs: the schedules, the job list and retry/cancel. Owner only.
package jobsapi

import (
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
	"github.com/jooservices/network-management/internal/platform/jobs"
)

// API serves the jobs endpoints.
type API struct {
	pool  *pgxpool.Pool
	audit audit.Writer
}

// New returns the API.
func New(pool *pgxpool.Pool) *API { return &API{pool: pool} }

// Schedule is a recurring job with the result of its last run.
type Schedule struct {
	Name         string     `json:"name"`
	Kind         string     `json:"kind"`
	Description  string     `json:"description"`
	EverySeconds int        `json:"every_seconds"`
	Enabled      bool       `json:"enabled"`
	NextRunAt    time.Time  `json:"next_run_at"`
	LastRunAt    *time.Time `json:"last_run_at"`
	LastJobID    *string    `json:"last_job_id"`
	LastResult   string     `json:"last_result"`
	LastDuration *int64     `json:"last_duration_ms"`
	LastError    string     `json:"last_error,omitempty"`
}

// Job is one queued or finished job.
type Job struct {
	ID          string     `json:"id"`
	Kind        string     `json:"kind"`
	State       string     `json:"state"`
	Attempts    int        `json:"attempts"`
	MaxAttempts int        `json:"max_attempts"`
	Progress    int        `json:"progress_pct"`
	Message     string     `json:"progress_msg"`
	LastError   string     `json:"last_error"`
	CreatedBy   string     `json:"created_by"`
	CreatedAt   time.Time  `json:"created_at"`
	StartedAt   *time.Time `json:"started_at"`
	FinishedAt  *time.Time `json:"finished_at"`
}

const jobCols = `id::text, kind, state, attempts, max_attempts, progress_pct, progress_msg, last_error, created_by, created_at, started_at, finished_at`

func scanJob(r interface{ Scan(...any) error }) (*Job, error) {
	j := &Job{}
	err := r.Scan(&j.ID, &j.Kind, &j.State, &j.Attempts, &j.MaxAttempts, &j.Progress, &j.Message, &j.LastError, &j.CreatedBy, &j.CreatedAt, &j.StartedAt, &j.FinishedAt)
	return j, err
}

// Routes mounts the endpoints inside a group that already requires a signed-in person. All need settings.write (the Owner).
func (a *API) Routes(r chi.Router) {
	owner := func(h func(w http.ResponseWriter, r *http.Request, p *identity.Principal)) http.HandlerFunc {
		return identity.Require("settings.write", func(w http.ResponseWriter, r *http.Request) { h(w, r, identity.PrincipalFrom(r.Context())) })
	}
	send := func(w http.ResponseWriter, status int, v any, err error) {
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, status, v)
	}
	r.Get("/jobs/schedules", owner(func(w http.ResponseWriter, r *http.Request, _ *identity.Principal) {
		rows, err := a.pool.Query(r.Context(), `SELECT s.name, s.job_kind, s.description, s.every_secs, s.enabled, s.next_run_at, s.last_run_at, s.last_job_id::text,
			coalesce(j.state,''), CASE WHEN j.finished_at IS NOT NULL THEN (extract(epoch FROM j.finished_at - coalesce(j.started_at, j.created_at))*1000)::bigint END, coalesce(j.last_error,'')
			FROM schedules s LEFT JOIN jobs j ON j.id = s.last_job_id ORDER BY s.name`)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		defer rows.Close()
		out := []Schedule{}
		for rows.Next() {
			var s Schedule
			if err := rows.Scan(&s.Name, &s.Kind, &s.Description, &s.EverySeconds, &s.Enabled, &s.NextRunAt, &s.LastRunAt, &s.LastJobID, &s.LastResult, &s.LastDuration, &s.LastError); err != nil {
				apierr.Write(w, err)
				return
			}
			out = append(out, s)
		}
		send(w, 200, map[string]any{"items": out}, rows.Err())
	}))
	r.Patch("/jobs/schedules/{name}", owner(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			Enabled *bool `json:"enabled"`
		}
		if !nhttp.DecodeStrict(w, r, &in) {
			return
		}
		if in.Enabled == nil {
			apierr.Write(w, apierr.Field("enabled", "required", "Say true or false."))
			return
		}
		name := chi.URLParam(r, "name")
		if err := a.setEnabled(r, p, name, *in.Enabled); err != nil {
			apierr.Write(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	r.Post("/jobs/schedules/{name}/run", owner(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		name := chi.URLParam(r, "name")
		var kind string
		if err := a.pool.QueryRow(r.Context(), `SELECT job_kind FROM schedules WHERE name=$1`, name).Scan(&kind); err != nil {
			apierr.Write(w, apierr.NotFound)
			return
		}
		var active int
		if err := a.pool.QueryRow(r.Context(), `SELECT count(*) FROM jobs WHERE kind=$1 AND state IN ('queued','running')`, kind).Scan(&active); err != nil {
			apierr.Write(w, err)
			return
		}
		if active > 0 {
			apierr.Write(w, apierr.Conflict("job_in_progress", "That job is already running", "Wait for it to finish."))
			return
		}
		id, err := jobs.RunNow(r.Context(), a.pool, name, p.Name)
		if err == nil {
			_ = a.audit.Record(r.Context(), a.pool, audit.Event{Actor: p.Actor(), Action: "job.run_now", TargetType: "schedule", TargetName: name, Detail: map[string]any{"job_id": id}})
		}
		send(w, 202, map[string]any{"jobId": id}, err)
	}))
	r.Get("/jobs", owner(func(w http.ResponseWriter, r *http.Request, _ *identity.Principal) {
		q := r.URL.Query()
		lim, _ := strconv.Atoi(q.Get("limit"))
		if lim <= 0 || lim > 200 {
			lim = 50
		}
		states := []string{}
		for _, s := range []string{q.Get("state"), q.Get("state2")} {
			if s != "" {
				states = append(states, s)
			}
		}
		rows, err := a.pool.Query(r.Context(), `SELECT `+jobCols+` FROM jobs WHERE (cardinality($1::text[]) = 0 OR state = ANY($1)) AND ($2 = '' OR kind = $2)
			ORDER BY created_at DESC, id DESC LIMIT $3`, states, q.Get("kind"), lim)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		defer rows.Close()
		out := []*Job{}
		for rows.Next() {
			j, err := scanJob(rows)
			if err != nil {
				apierr.Write(w, err)
				return
			}
			out = append(out, j)
		}
		send(w, 200, map[string]any{"items": out}, rows.Err())
	}))
	r.Get("/jobs/{id}", owner(func(w http.ResponseWriter, r *http.Request, _ *identity.Principal) {
		id, err := uuid.Parse(chi.URLParam(r, "id"))
		if err != nil {
			apierr.Write(w, apierr.NotFound)
			return
		}
		j, err := scanJob(a.pool.QueryRow(r.Context(), `SELECT `+jobCols+` FROM jobs WHERE id=$1`, id))
		if err != nil {
			apierr.Write(w, apierr.NotFound)
			return
		}
		nhttp.WriteJSON(w, 200, j)
	}))
	r.Post("/jobs/{id}/retry", owner(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		id, err := uuid.Parse(chi.URLParam(r, "id"))
		if err != nil {
			apierr.Write(w, apierr.NotFound)
			return
		}
		tag, err := a.pool.Exec(r.Context(), `UPDATE jobs SET state='queued', attempts=0, run_at=now(), last_error='', cancel_requested=false, lease_owner=NULL, lease_until=NULL, finished_at=NULL
			WHERE id=$1 AND state IN ('failed','dead')`, id)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		if tag.RowsAffected() == 0 {
			var n int
			_ = a.pool.QueryRow(r.Context(), `SELECT count(*) FROM jobs WHERE id=$1`, id).Scan(&n)
			if n == 0 {
				apierr.Write(w, apierr.NotFound)
				return
			}
			apierr.Write(w, apierr.Conflict("job_not_retryable", "Only failed jobs can be retried", "This job is not failed."))
			return
		}
		_ = a.audit.Record(r.Context(), a.pool, audit.Event{Actor: p.Actor(), Action: "job.retried", TargetType: "job", TargetID: id.String()})
		w.WriteHeader(http.StatusAccepted)
	}))
	r.Post("/jobs/{id}/cancel", owner(func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		id, err := uuid.Parse(chi.URLParam(r, "id"))
		if err != nil {
			apierr.Write(w, apierr.NotFound)
			return
		}
		if err := jobs.Cancel(r.Context(), a.pool, id); err != nil {
			apierr.Write(w, err)
			return
		}
		_ = a.audit.Record(r.Context(), a.pool, audit.Event{Actor: p.Actor(), Action: "job.cancel_requested", TargetType: "job", TargetID: id.String()})
		w.WriteHeader(http.StatusAccepted)
	}))
}

func (a *API) setEnabled(r *http.Request, p *identity.Principal, name string, enabled bool) error {
	var n int
	if err := a.pool.QueryRow(r.Context(), `SELECT count(*) FROM schedules WHERE name=$1`, name).Scan(&n); err != nil || n == 0 {
		return apierr.NotFound
	}
	if err := jobs.SetEnabled(r.Context(), a.pool, name, enabled); err != nil {
		return err
	}
	action := "job.schedule.disabled"
	if enabled {
		action = "job.schedule.enabled"
	}
	return a.audit.Record(r.Context(), a.pool, audit.Event{Actor: p.Actor(), Action: action, TargetType: "schedule", TargetName: name})
}
