package obs

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	"github.com/jooservices/network-management/internal/platform/crypto"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

// System serves the operator pages: system information and the backup heartbeat.
type System struct {
	pool    *pgxpool.Pool
	started time.Time
	now     func() time.Time
	audit   audit.Writer
}

// NewSystem returns the System endpoints; now defaults to time.Now.
func NewSystem(pool *pgxpool.Pool, now func() time.Time) *System {
	if now == nil {
		now = time.Now
	}
	return &System{pool: pool, started: now(), now: now}
}

const backupKey = "backup.last_success_at"

// Info is the body of GET /system/info.
type Info struct {
	UptimeSeconds     int64      `json:"uptimeSeconds"`
	DBSizeBytes       int64      `json:"dbSizeBytes"`
	JobQueueDepth     int        `json:"jobQueueDepth"`
	PollerLagSeconds  float64    `json:"pollerLagSeconds"`
	CheckerLagSeconds float64    `json:"checkerLagSeconds"`
	SinkStatus        string     `json:"sinkStatus"` // ok, failing or not_configured
	LastBackupAt      *time.Time `json:"lastBackupAt"`
}

// Info reads the current numbers.
func (s *System) Info(ctx context.Context) (*Info, error) {
	i := &Info{UptimeSeconds: int64(s.now().Sub(s.started).Seconds()), SinkStatus: "not_configured"}
	if err := s.pool.QueryRow(ctx, `SELECT pg_database_size(current_database())`).Scan(&i.DBSizeBytes); err != nil {
		return nil, err
	}
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM jobs WHERE state IN ('queued','running')`).Scan(&i.JobQueueDepth); err != nil {
		return nil, err
	}
	if err := s.pool.QueryRow(ctx, `SELECT coalesce(extract(epoch FROM greatest(now() - min(next_check_at), interval '0')), 0) FROM node_status WHERE next_check_at < now()`).Scan(&i.CheckerLagSeconds); err != nil {
		return nil, err
	}
	var raw []byte
	if err := s.pool.QueryRow(ctx, `SELECT value FROM settings WHERE key=$1 ORDER BY updated_at DESC LIMIT 1`, backupKey).Scan(&raw); err == nil {
		var at time.Time
		if json.Unmarshal(raw, &at) == nil {
			i.LastBackupAt = &at
		}
	}
	return i, nil
}

// Heartbeat records that a backup just succeeded (the backup script calls this with an Owner's API token).
func (s *System) Heartbeat(ctx context.Context, p *identity.Principal, at *time.Time) (time.Time, error) {
	t := s.now().UTC()
	if at != nil {
		t = at.UTC()
		if t.After(s.now().Add(5 * time.Minute)) {
			return t, apierr.Field("at", "in_future", "A backup cannot finish in the future.")
		}
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return t, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	raw, _ := json.Marshal(t)
	if _, err := tx.Exec(ctx, `INSERT INTO settings (org_id, key, value, updated_by) VALUES ((SELECT id FROM orgs ORDER BY created_at LIMIT 1), $1, $2, $3)
		ON CONFLICT (org_id, key) DO UPDATE SET value=EXCLUDED.value, updated_at=now(), updated_by=EXCLUDED.updated_by`, backupKey, raw, p.Name); err != nil {
		return t, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "system.backup.recorded", TargetType: "system", TargetName: "backup", Detail: map[string]any{"at": t}}); err != nil {
		return t, err
	}
	return t, tx.Commit(ctx)
}

// Routes mounts GET /system/info and POST /system/backup-heartbeat (Owner only: settings.write).
func (s *System) Routes(r chi.Router) {
	r.Get("/system/info", identity.Require("settings.write", func(w http.ResponseWriter, r *http.Request) {
		i, err := s.Info(r.Context())
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, http.StatusOK, i)
	}))
	r.Post("/system/backup-heartbeat", identity.Require("settings.write", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			At *time.Time `json:"at"`
		}
		if r.ContentLength != 0 {
			r.Body = http.MaxBytesReader(w, r.Body, 4096)
			dec := json.NewDecoder(r.Body)
			dec.DisallowUnknownFields()
			if err := dec.Decode(&in); err != nil {
				nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", `Send {"at": "<RFC 3339 time>"} or nothing.`)
				return
			}
		}
		t, err := s.Heartbeat(r.Context(), identity.PrincipalFrom(r.Context()), in.At)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, http.StatusOK, map[string]any{"lastBackupAt": t})
	}))
}

// KEKCheck is a readiness check: the vault key is loaded and can seal and open data. (The vault page itself is unlocked per
// session, so there is no global "vault locked" state to report.)
func KEKCheck(kek *crypto.KEK) nhttp.Check {
	return func(context.Context) error {
		if kek == nil {
			return errors.New("the vault key is not loaded")
		}
		env, err := crypto.Seal(kek, []byte("readiness"), []byte("readiness"))
		if err != nil {
			return errors.New("the vault key cannot seal data")
		}
		if _, err := crypto.Open(kek, env, []byte("readiness")); err != nil {
			return errors.New("the vault key cannot open data")
		}
		return nil
	}
}
