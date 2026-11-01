// Package retention deletes old rows. Modules register a handler for what they keep; one scheduled job runs them all in batches.
// The audit log is never touched here: it is append-only and has its own rules.
package retention

import (
	"context"
	"fmt"
	"sort"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// BatchSize is how many rows one handler pass may delete.
const BatchSize = 5000

// Handler removes rows older than olderThan and returns how many it removed. It must delete in batches of at most BatchSize rows
// and return when a pass removes fewer than that.
type Handler func(ctx context.Context, olderThan time.Time) (deleted int, err error)

// Policy says how long a handler's rows are kept. Keep returns the number of days (0 = keep forever).
type Policy func(ctx context.Context) (days int, err error)

type entry struct {
	handler Handler
	policy  Policy
}

var (
	mu       sync.Mutex
	registry = map[string]entry{}
)

// Register adds a handler under a unique name. Registering a name twice replaces it (tests rely on this).
func Register(name string, policy Policy, h Handler) {
	mu.Lock()
	defer mu.Unlock()
	registry[name] = entry{handler: h, policy: policy}
}

// Names lists the registered handlers.
func Names() []string {
	mu.Lock()
	defer mu.Unlock()
	out := make([]string, 0, len(registry))
	for n := range registry {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}

// Days is a fixed policy.
func Days(n int) Policy { return func(context.Context) (int, error) { return n, nil } }

// Result is what one handler did.
type Result struct {
	Name    string `json:"name"`
	Deleted int    `json:"deleted"`
	Error   string `json:"error,omitempty"`
}

// RunAll runs every handler once (each in as many batches as it needs) and returns what each removed. A failing handler does not stop the others.
func RunAll(ctx context.Context, now time.Time) []Result {
	var out []Result
	for _, name := range Names() {
		mu.Lock()
		e := registry[name]
		mu.Unlock()
		r := Result{Name: name}
		days, err := e.policy(ctx)
		if err != nil {
			r.Error = err.Error()
			out = append(out, r)
			continue
		}
		if days <= 0 {
			out = append(out, r)
			continue
		}
		cutoff := now.AddDate(0, 0, -days)
		for pass := 0; pass < 1000; pass++ { // a hard stop so a buggy handler cannot loop forever
			n, err := e.handler(ctx, cutoff)
			r.Deleted += n
			if err != nil {
				r.Error = err.Error()
				break
			}
			if n < BatchSize {
				break
			}
		}
		out = append(out, r)
	}
	return out
}

// DeleteBatch is the usual handler body: delete up to BatchSize rows of a table whose time column is older than the cutoff.
// table and column are code constants, never user input.
func DeleteBatch(ctx context.Context, pool *pgxpool.Pool, table, column, extra string, olderThan time.Time) (int, error) {
	q := fmt.Sprintf(`DELETE FROM %[1]s WHERE ctid IN (SELECT ctid FROM %[1]s WHERE %[2]s < $1 %[3]s LIMIT %[4]d)`, table, column, extra, BatchSize)
	tag, err := pool.Exec(ctx, q, olderThan)
	if err != nil {
		return 0, err
	}
	return int(tag.RowsAffected()), nil
}

// RegisterBuiltins registers the handlers for the platform's own tables: finished job history, expired sessions and login challenges.
func RegisterBuiltins(pool *pgxpool.Pool, jobHistoryDays int) {
	Register("jobs.history", Days(jobHistoryDays), func(ctx context.Context, t time.Time) (int, error) {
		return DeleteBatch(ctx, pool, "jobs", "finished_at", "AND state IN ('succeeded','failed','dead','cancelled')", t)
	})
	Register("auth.sessions", Days(1), func(ctx context.Context, t time.Time) (int, error) {
		return DeleteBatch(ctx, pool, "sessions", "expires_at", "", t)
	})
}
