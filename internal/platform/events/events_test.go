package events_test

import (
	"testing"
	"time"

	"github.com/jooservices/network-management/internal/platform/events"
)

func recv(t *testing.T, s *events.Subscription) (events.Event, bool) {
	t.Helper()
	select {
	case e, ok := <-s.C:
		return e, ok
	case <-time.After(200 * time.Millisecond):
		return events.Event{}, false
	}
}

func TestSubscribersGetOnlyTheirTypes(t *testing.T) {
	b := events.New()
	nodes := b.Subscribe(4, "node.changed")
	all := b.Subscribe(4)
	b.Publish(events.Event{Type: "node.changed", Payload: 1})
	b.Publish(events.Event{Type: "link.changed", Payload: 2})
	if e, ok := recv(t, nodes); !ok || e.Payload != 1 {
		t.Fatalf("nodes subscriber: %+v %v", e, ok)
	}
	if _, ok := recv(t, nodes); ok {
		t.Fatal("nodes subscriber must not get link events")
	}
	if _, ok := recv(t, all); !ok {
		t.Fatal("all-types subscriber must get the first event")
	}
	if e, ok := recv(t, all); !ok || e.Type != "link.changed" || e.At.IsZero() {
		t.Fatalf("second event: %+v %v", e, ok)
	}
}

func TestSlowSubscriberNeverBlocksAndLosesOldest(t *testing.T) {
	b := events.New()
	s := b.Subscribe(2)
	done := make(chan struct{})
	go func() {
		for i := 0; i < 100; i++ {
			b.Publish(events.Event{Type: "x", Payload: i})
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("publisher blocked on a full subscriber")
	}
	if s.Dropped() != 98 {
		t.Fatalf("want 98 dropped, got %d", s.Dropped())
	}
	e1, _ := recv(t, s)
	e2, _ := recv(t, s)
	if e1.Payload != 98 || e2.Payload != 99 {
		t.Fatalf("newest events must survive: %v %v", e1.Payload, e2.Payload)
	}
}

func TestCloseStopsDelivery(t *testing.T) {
	b := events.New()
	s := b.Subscribe(1)
	s.Close()
	if _, ok := <-s.C; ok {
		t.Fatal("channel must be closed")
	}
	b.Publish(events.Event{Type: "x"})
	s.Close()
}

func TestCollectorPublishesOnlyAfterFlush(t *testing.T) {
	b := events.New()
	s := b.Subscribe(4)
	var c events.Collector
	c.Add(events.Event{Type: "a"})
	if _, ok := recv(t, s); ok {
		t.Fatal("nothing may be published before the commit")
	}
	c.Flush(b)
	if _, ok := recv(t, s); !ok {
		t.Fatal("flush must publish")
	}
	c.Add(events.Event{Type: "b"})
	c.Discard()
	c.Flush(b)
	if _, ok := recv(t, s); ok {
		t.Fatal("a rolled-back event must never be published")
	}
}
