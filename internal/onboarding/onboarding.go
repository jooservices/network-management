// Package onboarding computes the getting-started checklist from what already exists: it stores only whether it was dismissed.
package onboarding

import (
	"context"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

// Step is one line of the checklist.
type Step struct {
	ID      string `json:"id"`
	Done    bool   `json:"done"`
	Skipped bool   `json:"skipped"`
	Link    string `json:"link"`
}

// FirstRun summarises the first finished scan.
type FirstRun struct {
	RunID          string `json:"runId"`
	DevicesFound   int    `json:"devicesFound"`
	AutoIdentified int    `json:"autoIdentified"`
	WaitingReview  int    `json:"waitingForReview"`
	VMsSynced      *int   `json:"vmsSynced"`
}

// State is the response of GET /onboarding.
type State struct {
	Dismissed bool      `json:"dismissed"`
	Steps     []Step    `json:"steps"`
	FirstRun  *FirstRun `json:"firstRun"`
}

// Service reads the state.
type Service struct {
	pool  *pgxpool.Pool
	audit audit.Writer
	// HypervisorEnabled says whether the hypervisor module is part of this build.
	HypervisorEnabled bool
}

// New returns a Service.
func New(pool *pgxpool.Pool, hypervisorEnabled bool) *Service {
	return &Service{pool: pool, HypervisorEnabled: hypervisorEnabled}
}

func has(p *identity.Principal, perm string) bool {
	for _, g := range p.Grants {
		if g.Permissions[perm] {
			return true
		}
	}
	return false
}

func (s *Service) count(ctx context.Context, sql string) int {
	var n int
	_ = s.pool.QueryRow(ctx, sql).Scan(&n)
	return n
}

// Get computes the checklist for a person: only the steps they could do themselves.
func (s *Service) Get(ctx context.Context, p *identity.Principal) (*State, error) {
	st := &State{Steps: []Step{}}
	var skipped bool
	_ = s.pool.QueryRow(ctx, `SELECT dismissed, hypervisors_skipped FROM onboarding_state ORDER BY org_id LIMIT 1`).Scan(&st.Dismissed, &skipped)
	scans := s.count(ctx, `SELECT count(*) FROM discovery_runs WHERE state='succeeded'`)
	queue := s.count(ctx, `SELECT count(*) FROM discovery_candidates WHERE tab <> 'ignored'`)
	if has(p, "credential.write") {
		st.Steps = append(st.Steps, Step{ID: "profile", Done: s.count(ctx, `SELECT count(*) FROM credential_profiles`) > 0, Link: "/vault?section=profiles"})
	}
	if has(p, "discovery.manage") {
		st.Steps = append(st.Steps, Step{ID: "targets", Done: s.count(ctx, `SELECT count(*) FROM discovery_targets`) > 0, Link: "/discovery"})
	}
	if s.HypervisorEnabled && has(p, "hypervisor.manage") {
		st.Steps = append(st.Steps, Step{ID: "hypervisors", Done: s.count(ctx, `SELECT count(*) FROM hypervisor_connections`) > 0, Skipped: skipped, Link: "/vmsync"})
	}
	if has(p, "discovery.run") {
		st.Steps = append(st.Steps, Step{ID: "first_scan", Done: scans > 0, Link: "/discovery"})
	}
	if has(p, "discovery.review") {
		st.Steps = append(st.Steps, Step{ID: "review", Done: scans > 0 && queue == 0, Link: "/discovery?tab=review"})
	}
	if scans > 0 {
		fr := &FirstRun{}
		var found, newN int
		if err := s.pool.QueryRow(ctx, `SELECT id::text, hosts_alive, hosts_new FROM discovery_runs WHERE state='succeeded' ORDER BY finished_at ASC LIMIT 1`).Scan(&fr.RunID, &found, &newN); err == nil {
			fr.DevicesFound, fr.AutoIdentified = found, newN
			fr.WaitingReview = queue
			if s.HypervisorEnabled {
				n := s.count(ctx, `SELECT count(*) FROM hypervisor_vms`)
				fr.VMsSynced = &n
			}
			st.FirstRun = fr
		}
	}
	return st, nil
}

func (s *Service) set(ctx context.Context, p *identity.Principal, col string, v bool, action string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO onboarding_state (org_id, `+col+`) VALUES ((SELECT id FROM orgs ORDER BY created_at LIMIT 1), $1)
		ON CONFLICT (org_id) DO UPDATE SET `+col+` = $1`, v); err != nil {
		return err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: action, TargetType: "org", TargetName: "onboarding"}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Routes mounts the endpoints inside a group that already requires a signed-in person.
func (s *Service) Routes(r chi.Router) {
	send := func(w http.ResponseWriter, err error) {
		if err != nil {
			apierr.Write(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
	r.Get("/onboarding", func(w http.ResponseWriter, r *http.Request) {
		v, err := s.Get(r.Context(), identity.PrincipalFrom(r.Context()))
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, v)
	})
	r.Post("/onboarding/dismiss", identity.Require("discovery.run", func(w http.ResponseWriter, r *http.Request) {
		send(w, s.set(r.Context(), identity.PrincipalFrom(r.Context()), "dismissed", true, "onboarding.dismissed"))
	}))
	r.Post("/onboarding/reopen", identity.Require("discovery.run", func(w http.ResponseWriter, r *http.Request) {
		send(w, s.set(r.Context(), identity.PrincipalFrom(r.Context()), "dismissed", false, "onboarding.reopened"))
	}))
	r.Post("/onboarding/steps/hypervisors/skip", identity.Require("hypervisor.manage", func(w http.ResponseWriter, r *http.Request) {
		send(w, s.set(r.Context(), identity.PrincipalFrom(r.Context()), "hypervisors_skipped", true, "onboarding.hypervisors_skipped"))
	}))
}
