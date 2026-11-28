package idempotency

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	stateInProgress = "in_progress"
	stateCompleted  = "completed"
)

// row is what the table holds for one key.
type row struct {
	method   string
	path     string
	hash     []byte
	state    string
	response []byte
}

// matches reports whether the stored request is the same request as req: same method, path and body.
func (r row) matches(req request) bool {
	return r.method == req.method && r.path == req.path && string(r.hash) == string(req.hash)
}

type store struct{ pool *pgxpool.Pool }

// begin claims the key for req. It returns nil when req now owns the key (a new key, an expired one or an abandoned one) and the
// stored row when another request holds it.
func (s store) begin(ctx context.Context, req request) (*row, error) {
	tag, err := s.pool.Exec(ctx, `
		INSERT INTO idempotency_keys (actor, key, org_id, method, path, body_sha256, state, created_at, expires_at)
		VALUES ($1, $2, (SELECT id FROM orgs ORDER BY created_at LIMIT 1), $3, $4, $5, 'in_progress', $6, $7)
		ON CONFLICT (actor, key) DO UPDATE
		   SET org_id = EXCLUDED.org_id, method = EXCLUDED.method, path = EXCLUDED.path, body_sha256 = EXCLUDED.body_sha256,
		       state = 'in_progress', status = NULL, response = NULL, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at
		 WHERE idempotency_keys.expires_at <= $6
		    OR (idempotency_keys.state = 'in_progress' AND idempotency_keys.created_at <= $8)`,
		req.actor, req.key, req.method, req.path, req.hash, req.now, req.expires, req.lease)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 1 {
		return nil, nil
	}
	var held row
	err = s.pool.QueryRow(ctx, `SELECT method, path, body_sha256, state, response FROM idempotency_keys WHERE actor = $1 AND key = $2`,
		req.actor, req.key).Scan(&held.method, &held.path, &held.hash, &held.state, &held.response)
	if errors.Is(err, pgx.ErrNoRows) { // released between the insert and the read: try to claim it again
		return s.begin(ctx, req)
	}
	if err != nil {
		return nil, err
	}
	return &held, nil
}

// complete keeps the sealed response under the key.
func (s store) complete(ctx context.Context, req request, status int, sealed []byte) error {
	_, err := s.pool.Exec(ctx, `UPDATE idempotency_keys SET state = 'completed', status = $3, response = $4 WHERE actor = $1 AND key = $2 AND state = 'in_progress'`,
		req.actor, req.key, status, sealed)
	return err
}

// release frees a key that was claimed but not completed, so the client may retry.
func (s store) release(ctx context.Context, req request) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM idempotency_keys WHERE actor = $1 AND key = $2 AND state = 'in_progress'`, req.actor, req.key)
	return err
}

// DeleteExpired removes up to batch rows that expired before olderThan and returns how many it removed. It is the handler of the
// daily retention job (internal/platform/retention).
func DeleteExpired(ctx context.Context, pool *pgxpool.Pool, olderThan time.Time, batch int) (int, error) {
	tag, err := pool.Exec(ctx, `DELETE FROM idempotency_keys WHERE (actor, key) IN
		(SELECT actor, key FROM idempotency_keys WHERE expires_at < $1 ORDER BY expires_at LIMIT $2)`, olderThan, batch)
	return int(tag.RowsAffected()), err
}
