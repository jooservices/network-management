package discovery

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apierr"
	"github.com/jooservices/network-management/internal/platform/events"
	"github.com/jooservices/network-management/internal/settings"
	"github.com/jooservices/network-management/internal/status"
)

// Service is the discovery module: targets, scans, fingerprinting, merge and the review queue.
type Service struct {
	pool       *pgxpool.Pool
	bus        *events.Bus
	inv        *inventory.Service
	settings   *settings.Service
	prober     status.Prober
	neighbours Neighbours
	observer   Observer
	audit      audit.Writer
	log        *slog.Logger
	now        func() time.Time
	tick       time.Duration

	mu     sync.Mutex
	cancel map[string]context.CancelFunc
	hold   chan struct{}

	rulesMu    sync.Mutex
	rulesReady bool

	probesMu sync.Mutex
	probes   map[string]storedProbe

	gmu   sync.Mutex
	gconc concLimit
	gpace pace
}

// New returns a discovery service. prober, bus and log may be nil.
func New(pool *pgxpool.Pool, bus *events.Bus, inv *inventory.Service, set *settings.Service, prober status.Prober, log *slog.Logger) *Service {
	if prober == nil {
		prober = status.NetProber{}
	}
	if log == nil {
		log = slog.New(slog.DiscardHandler)
	}
	s := &Service{
		pool: pool, bus: bus, inv: inv, settings: set, prober: prober, log: log,
		now: time.Now, neighbours: LinuxNeighbours{}, observer: NetObserver{},
		cancel: map[string]context.CancelFunc{}, probes: map[string]storedProbe{},
	}
	s.gconc.cond = sync.NewCond(&s.gconc.mu)
	return s
}

// SetNow replaces the clock. Tests move time with the apptest clock.
func (s *Service) SetNow(now func() time.Time) {
	if now != nil {
		s.now = now
	}
}

// SetObserver replaces the identification source. Tests inject a lab observer.
func (s *Service) SetObserver(o Observer) {
	if o != nil {
		s.observer = o
	}
}

// SetNeighbours replaces the ARP source. Tests inject a lab table.
func (s *Service) SetNeighbours(n Neighbours) {
	if n != nil {
		s.neighbours = n
	}
}

// BlockRuns makes the next scans wait until ReleaseRuns. Tests use it to hold a run in progress.
func (s *Service) BlockRuns() {
	s.mu.Lock()
	s.hold = make(chan struct{})
	s.mu.Unlock()
}

// ReleaseRuns lets held scans continue.
func (s *Service) ReleaseRuns() {
	s.mu.Lock()
	if s.hold != nil {
		close(s.hold)
		s.hold = nil
	}
	s.mu.Unlock()
}

func (s *Service) waitHold(ctx context.Context) error {
	s.mu.Lock()
	h := s.hold
	s.mu.Unlock()
	if h == nil {
		return nil
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-h:
		return nil
	}
}

func (s *Service) clearCancel(id string) {
	s.mu.Lock()
	delete(s.cancel, id)
	s.mu.Unlock()
}

// Run marks scans that were still running as interrupted, then starts a target whenever it is due.
func (s *Service) Run(ctx context.Context) {
	if err := s.Interrupt(ctx); err != nil && s.log != nil {
		s.log.Warn("discovery interrupt pass failed", "error", err.Error())
	}
	every := s.tick
	if every <= 0 {
		every = 30 * time.Second
	}
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if err := s.Tick(ctx); err != nil && s.log != nil {
				s.log.Warn("discovery schedule failed", "error", err.Error())
			}
		}
	}
}

func (s *Service) publish(typ string, payload any) {
	if s.bus == nil {
		return
	}
	s.bus.Publish(events.Event{Type: typ, Payload: payload})
}

func (s *Service) record(ctx context.Context, q audit.Querier, p *identity.Principal, action, targetType, id, name string, detail map[string]any) error {
	actor := audit.System("discovery")
	if p != nil {
		actor = p.Actor()
	}
	return s.audit.Record(ctx, q, audit.Event{Actor: actor, Action: action, TargetType: targetType, TargetID: id, TargetName: name, Detail: detail})
}

func problemCode(err error) string {
	var p *apierr.Problem
	if errors.As(err, &p) {
		return p.Code
	}
	return ""
}

func uniqueViolation(err error) string {
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "23505" {
		return pe.ConstraintName
	}
	return ""
}

func isNoRows(err error) bool { return errors.Is(err, pgx.ErrNoRows) }

func (s *Service) orgLoc(ctx context.Context) *time.Location {
	if s.settings == nil {
		return time.UTC
	}
	v, err := s.settings.Get(ctx, "organisation.time_zone")
	if err != nil {
		return time.UTC
	}
	name, _ := v.(string)
	loc, err := time.LoadLocation(name)
	if err != nil || loc == nil {
		return time.UTC
	}
	return loc
}

// pace spaces packets. gap is the minimum time between sends.
type pace struct {
	mu   sync.Mutex
	next time.Time
	gap  time.Duration
}

// concLimit caps how many probes are in flight.
type concLimit struct {
	mu   sync.Mutex
	cond *sync.Cond
	n    int
	max  int
}

func (c *concLimit) acquire(ctx context.Context, max int) error {
	if max < 1 {
		max = 1
	}
	c.mu.Lock()
	if c.max != max {
		c.max = max
	}
	for c.n >= c.max {
		if ctx.Err() != nil {
			c.mu.Unlock()
			return ctx.Err()
		}
		wait := time.AfterFunc(2*time.Millisecond, func() {
			c.mu.Lock()
			c.cond.Broadcast()
			c.mu.Unlock()
		})
		c.cond.Wait()
		wait.Stop()
	}
	if ctx.Err() != nil {
		c.mu.Unlock()
		return ctx.Err()
	}
	c.n++
	c.mu.Unlock()
	return nil
}

func (c *concLimit) release() {
	c.mu.Lock()
	if c.n > 0 {
		c.n--
	}
	c.cond.Broadcast()
	c.mu.Unlock()
}

func newLimit() *concLimit {
	c := &concLimit{}
	c.cond = sync.NewCond(&c.mu)
	return c
}

func gapFor(pps int) time.Duration {
	if pps < 1 {
		pps = 1
	}
	return time.Second / time.Duration(pps)
}

// waitSend reserves the next send on both the scan's own rate and the global rate.
// The wait is the longer of the two gaps, so the two limits do not stack.
func (s *Service) waitSend(ctx context.Context, local *pace, localGap, globalGap time.Duration) error {
	s.gpace.mu.Lock()
	local.mu.Lock()
	now := time.Now()
	when := now
	if s.gpace.next.After(when) {
		when = s.gpace.next
	}
	if local.next.After(when) {
		when = local.next
	}
	s.gpace.next = when.Add(globalGap)
	local.next = when.Add(localGap)
	local.mu.Unlock()
	s.gpace.mu.Unlock()
	if !when.After(now) {
		return nil
	}
	timer := time.NewTimer(when.Sub(now))
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func (s *Service) acquireProbe(ctx context.Context, local *concLimit, localMax, globalMax int) error {
	if err := s.gconc.acquire(ctx, globalMax); err != nil {
		return err
	}
	if err := local.acquire(ctx, localMax); err != nil {
		s.gconc.release()
		return err
	}
	return nil
}

func (s *Service) releaseProbe(local *concLimit) {
	local.release()
	s.gconc.release()
}
