package discovery

import "context"

// Tick starts every enabled target whose next_run_at has passed.
// A target that already has a scan running is skipped and the skip is written on that run.
func (s *Service) Tick(ctx context.Context) error {
	rows, err := s.pool.Query(ctx, `SELECT id::text FROM discovery_targets WHERE enabled AND next_run_at IS NOT NULL AND next_run_at <= $1 ORDER BY next_run_at`, s.now())
	if err != nil {
		return err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		var active bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM discovery_runs WHERE target_id=$1 AND state IN ('queued','running'))`, id).Scan(&active); err != nil {
			return err
		}
		if active {
			s.noteSkip(ctx, id)
		} else if _, err := s.StartRun(ctx, nil, id, "schedule", false); err != nil {
			if problemCode(err) == "run_in_progress" {
				s.noteSkip(ctx, id)
			} else if s.log != nil {
				s.log.Warn("discovery schedule start failed", "target", id, "error", err.Error())
			}
		}
		if err := s.advance(ctx, id); err != nil && s.log != nil {
			s.log.Warn("discovery schedule advance failed", "target", id, "error", err.Error())
		}
	}
	return nil
}

func (s *Service) advance(ctx context.Context, id string) error {
	t, err := s.loadTarget(ctx, id)
	if err != nil {
		return err
	}
	nxt, err := s.scheduleNext(ctx, s.now(), t)
	if err != nil {
		return err
	}
	_, err = s.pool.Exec(ctx, `UPDATE discovery_targets SET next_run_at=$2, updated_at=now() WHERE id=$1`, id, nxt)
	return err
}
