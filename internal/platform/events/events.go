// Package events is a small in-process event bus.
//
// Modules announce what happened ("node.changed") and other modules listen, without importing each other. Delivery is
// best-effort and never blocks the publisher: every subscriber has a bounded buffer, and when it is full the oldest event is
// dropped and counted. Publish events only after the database transaction has committed, using a Collector.
package events

import (
	"sync"
	"sync/atomic"
	"time"
)

// Event is one thing that happened.
type Event struct {
	Type    string
	At      time.Time
	Payload any
}

// Subscription receives events on C until Close is called.
type Subscription struct {
	C       <-chan Event
	ch      chan Event
	types   map[string]bool
	bus     *Bus
	id      int
	dropped atomic.Int64
}

// Dropped is how many events this subscriber lost because it was too slow.
func (s *Subscription) Dropped() int64 { return s.dropped.Load() }

// Close stops delivery and closes C.
func (s *Subscription) Close() { s.bus.remove(s.id) }

// Bus connects publishers and subscribers.
type Bus struct {
	mu   sync.Mutex
	subs map[int]*Subscription
	next int
}

// New returns an empty bus.
func New() *Bus { return &Bus{subs: map[int]*Subscription{}} }

// Subscribe listens to the given event types (all types when none are given) with a buffer of the given size (at least 1).
func (b *Bus) Subscribe(buffer int, types ...string) *Subscription {
	if buffer < 1 {
		buffer = 1
	}
	ch := make(chan Event, buffer)
	s := &Subscription{C: ch, ch: ch, bus: b, types: map[string]bool{}}
	for _, t := range types {
		s.types[t] = true
	}
	b.mu.Lock()
	b.next++
	s.id = b.next
	b.subs[s.id] = s
	b.mu.Unlock()
	return s
}

func (b *Bus) remove(id int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if s, ok := b.subs[id]; ok {
		delete(b.subs, id)
		close(s.ch)
	}
}

// Publish sends an event to every matching subscriber without blocking.
func (b *Bus) Publish(e Event) {
	if e.At.IsZero() {
		e.At = time.Now().UTC()
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, s := range b.subs {
		if len(s.types) > 0 && !s.types[e.Type] {
			continue
		}
		for {
			select {
			case s.ch <- e:
			default:
				select {
				case <-s.ch:
					s.dropped.Add(1)
					continue
				default:
				}
			}
			break
		}
	}
}

// Collector gathers events during a transaction so they are published only after it commits.
type Collector struct {
	mu     sync.Mutex
	events []Event
}

// Add remembers an event.
func (c *Collector) Add(e Event) {
	c.mu.Lock()
	c.events = append(c.events, e)
	c.mu.Unlock()
}

// Flush publishes the remembered events. Call it after a successful commit.
func (c *Collector) Flush(b *Bus) {
	c.mu.Lock()
	evs := c.events
	c.events = nil
	c.mu.Unlock()
	for _, e := range evs {
		b.Publish(e)
	}
}

// Discard forgets the remembered events. Call it when the transaction rolls back.
func (c *Collector) Discard() {
	c.mu.Lock()
	c.events = nil
	c.mu.Unlock()
}
