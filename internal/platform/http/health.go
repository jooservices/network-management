package http

import (
	"context"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/jooservices/network-management/internal/platform/http/api"
	"github.com/jooservices/network-management/internal/version"
)

// readinessTimeout is how long all checks together may take before /health/ready answers.
const readinessTimeout = 3 * time.Second

// Check is one readiness probe. It returns nil when the part it watches is healthy.
type Check func(ctx context.Context) error

// Readiness collects the readiness checks of the service. Modules add their own (database, vault key, and so on).
type Readiness struct {
	mu     sync.RWMutex
	checks map[string]Check
}

// NewReadiness returns an empty set of checks.
func NewReadiness() *Readiness { return &Readiness{checks: map[string]Check{}} }

// Add registers a named check. A second check with the same name replaces the first.
func (r *Readiness) Add(name string, c Check) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.checks[name] = c
}

// Evaluate runs every check and returns their names in order and the names of the failing ones. The error text of a check is
// never returned: it may carry an address or a path.
func (r *Readiness) Evaluate(ctx context.Context) (names []string, failing map[string]string) {
	r.mu.RLock()
	checks := make(map[string]Check, len(r.checks))
	for n, c := range r.checks {
		names = append(names, n)
		checks[n] = c
	}
	r.mu.RUnlock()
	sort.Strings(names)
	failing = map[string]string{}
	for _, n := range names {
		if checks[n](ctx) != nil {
			failing[n] = "failed"
		}
	}
	if forcedNotReady() {
		failing["forced"] = "failed"
	}
	return names, failing
}

// platformAPI answers the three platform operations of the generated server interface (JOONETM-290). Every other operation of
// that interface is the generated Unimplemented one and is never routed here; the modules mount their own handlers.
type platformAPI struct {
	api.Unimplemented
	ready *Readiness
}

// HealthLive answers 200 whenever the process runs.
func (platformAPI) HealthLive(w http.ResponseWriter, _ *http.Request) {
	WriteJSON(w, http.StatusOK, api.Status{Status: "live"})
}

// HealthReady answers 200 when every check passes and 503 with the failing names when one does not.
func (p platformAPI) HealthReady(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), readinessTimeout)
	defer cancel()
	names, failing := p.ready.Evaluate(ctx)
	if len(failing) > 0 {
		WriteJSON(w, http.StatusServiceUnavailable, api.Status{Status: "not_ready", Failing: &failing})
		return
	}
	WriteJSON(w, http.StatusOK, api.Status{Status: "ready", Checks: &names})
}

// GetVersion answers with the build identity set by ldflags.
func (platformAPI) GetVersion(w http.ResponseWriter, _ *http.Request) {
	v := version.Get()
	built, err := time.Parse(time.RFC3339, v.Built)
	if err != nil {
		built = time.Unix(0, 0).UTC() // a build made without ldflags
	}
	WriteJSON(w, http.StatusOK, api.Version{Version: v.Version, Commit: v.Commit, Built: built})
}
