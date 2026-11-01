package http

import (
	"context"
	"net/http"
	"sort"
	"sync"
	"time"
)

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

// Live answers 200 whenever the process runs.
func Live(w http.ResponseWriter, _ *http.Request) {
	WriteJSON(w, http.StatusOK, map[string]string{"status": "live"})
}

// Handler answers 200 when every check passes and 503 with the failing names when one does not.
func (r *Readiness) Handler() http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		ctx, cancel := context.WithTimeout(req.Context(), 3*time.Second)
		defer cancel()
		r.mu.RLock()
		names := make([]string, 0, len(r.checks))
		for n := range r.checks {
			names = append(names, n)
		}
		r.mu.RUnlock()
		sort.Strings(names)
		failing := map[string]string{}
		for _, n := range names {
			r.mu.RLock()
			c := r.checks[n]
			r.mu.RUnlock()
			if err := c(ctx); err != nil {
				failing[n] = "failed"
			}
		}
		if len(failing) > 0 {
			WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"status": "not_ready", "failing": failing})
			return
		}
		WriteJSON(w, http.StatusOK, map[string]any{"status": "ready", "checks": names})
	}
}
