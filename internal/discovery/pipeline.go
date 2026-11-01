package discovery

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/jooservices/network-management/internal/discovery/fingerprint"
)

// execute runs one persisted scan to the end. It is safe to call after the process that started it has gone:
// Interrupt has already marked those runs, and this method refuses to continue a run that is no longer active.
func (s *Service) execute(runID string) {
	ctx, cancel := context.WithCancel(context.Background())
	s.mu.Lock()
	s.cancel[runID] = cancel
	s.mu.Unlock()
	defer cancel()
	defer s.clearCancel(runID)

	var ended sync.Once
	var final counts
	end := func(state string, c counts, warnings []string, errText string) {
		ended.Do(func() {
			final = c
			s.finish(context.Background(), runID, state, c, warnings, errText)
		})
	}
	defer func() {
		if rec := recover(); rec != nil {
			if s.log != nil {
				s.log.Error("discovery scan panic", "run", runID, "error", fmt.Sprint(rec))
			}
			end("failed", final, nil, "The scan stopped unexpectedly.")
		}
	}()

	if err := s.waitHold(ctx); err != nil {
		if s.stillActive(context.Background(), runID) {
			end("cancelled", counts{}, nil, "")
		}
		return
	}
	if !s.stillActive(context.Background(), runID) {
		return
	}
	if ctx.Err() != nil || s.cancelRequested(context.Background(), runID) {
		end("cancelled", counts{}, nil, "")
		return
	}
	bg := context.Background()
	target, err := s.targetOfRun(bg, runID)
	if err != nil {
		end("failed", counts{}, nil, "The scan target no longer exists.")
		return
	}
	rules, hints, auto, review, unknown, gconc, gpps, err := s.scanInputs(bg)
	if err != nil {
		end("failed", counts{}, nil, "The scan could not load its rules.")
		return
	}
	hosts, warnings, sweepErr := s.sweep(ctx, target, gconc, gpps)
	c := counts{alive: len(hosts)}
	if sweepErr != nil && ctx.Err() == nil {
		end("failed", c, warnings, "The sweep could not finish.")
		return
	}
	var last time.Time
	for i, h := range hosts {
		if ctx.Err() != nil || s.cancelRequested(bg, runID) {
			end("cancelled", c, warnings, "")
			return
		}
		outcome, tab, merr := s.mergeHost(bg, nil, runID, target, h, rules, hints, auto, review, unknown, false)
		if merr != nil {
			if s.log != nil {
				s.log.Warn("discovery merge failed", "ip", h.IP, "error", merr.Error())
			}
			end("failed", c, warnings, "The scan could not record a host.")
			return
		}
		addCount(&c, outcome, tab)
		if last.IsZero() || time.Since(last) >= time.Second || i == len(hosts)-1 {
			s.flushCounts(bg, runID, c)
			s.progress(runID, target.ID, c)
			last = time.Now()
		}
	}
	if ctx.Err() != nil || s.cancelRequested(bg, runID) {
		end("cancelled", c, warnings, "")
		return
	}
	end("succeeded", c, warnings, "")
}

func addCount(c *counts, outcome, tab string) {
	switch outcome {
	case "created":
		c.neu++
	case "updated":
		c.updated++
	case "ignored":
		c.ignored++
	case "failed":
		c.errors++
	case "queued":
		if tab == "unrecognised" {
			c.unrecognised++
		} else {
			c.queued++
		}
	}
}

func (s *Service) targetOfRun(ctx context.Context, runID string) (*Target, error) {
	var id string
	err := s.pool.QueryRow(ctx, `SELECT coalesce(target_id::text,'') FROM discovery_runs WHERE id=$1`, runID).Scan(&id)
	if err != nil || id == "" {
		return nil, err
	}
	return s.loadTarget(ctx, id)
}

func (s *Service) scanInputs(ctx context.Context) (rules []fingerprint.Rule, hints []fingerprint.Hint, auto, review int, unknown bool, gconc, gpps int, err error) {
	auto, review = 90, 60
	gconc, gpps = 256, 1000
	if err = s.ensureRules(ctx); err != nil {
		return
	}
	if rules, err = s.fetchRules(ctx); err != nil {
		return
	}
	if hints, err = s.fetchHints(ctx); err != nil {
		return
	}
	if s.settings != nil {
		if v, e := s.settings.Int(ctx, "discovery.auto_accept_confidence"); e == nil && v > 0 {
			auto = v
		}
		if v, e := s.settings.Int(ctx, "discovery.review_confidence"); e == nil && v > 0 {
			review = v
		}
		if v, e := s.settings.Bool(ctx, "discovery.auto_create_unknown"); e == nil {
			unknown = v
		}
		if v, e := s.settings.Int(ctx, "discovery.limits.global_concurrency"); e == nil && v > 0 {
			gconc = v
		}
		if v, e := s.settings.Int(ctx, "discovery.limits.global_pps"); e == nil && v > 0 {
			gpps = v
		}
	}
	if review >= auto && auto > 1 {
		review = auto - 1
	}
	return
}
