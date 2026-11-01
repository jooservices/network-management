package audit_test

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/platform/db/dbtest"
)

func TestRecordListAndFilter(t *testing.T) {
	pool := dbtest.Pool(t)
	ctx := context.Background()
	var w audit.Writer
	u := audit.Actor{Type: "user", ID: "u1", Name: "Viet Vu"}
	for _, e := range []audit.Event{
		{Actor: u, Action: "node.created", TargetType: "node", TargetID: "n1", TargetName: "sim-ds925", Detail: map[string]any{"zone": "Lab LAN"}},
		{Actor: u, Action: "credential.revealed", TargetType: "node", TargetID: "n1", TargetName: "sim-ds925", Detail: map[string]any{"reason": "firmware"}},
		{Actor: audit.System("scheduler"), Action: "scan.run", TargetType: "target", TargetName: "10.99.1.0/24"},
	} {
		if err := w.Record(ctx, pool, e); err != nil {
			t.Fatal(err)
		}
	}
	all, next, err := audit.List(ctx, pool, audit.Filter{})
	if err != nil || len(all) != 3 || next != 0 || all[0].Action != "scan.run" {
		t.Fatalf("list newest first: %d %v %v", len(all), err, all)
	}
	cred, _, _ := audit.List(ctx, pool, audit.Filter{ActionLike: "credential."})
	if len(cred) != 1 || cred[0].Detail["reason"] != "firmware" {
		t.Fatalf("action filter: %+v", cred)
	}
	byActor, _, _ := audit.List(ctx, pool, audit.Filter{Actor: "Viet Vu"})
	byText, _, _ := audit.List(ctx, pool, audit.Filter{Text: "DS925"})
	if len(byActor) != 2 || len(byText) != 2 {
		t.Fatalf("actor %d text %d", len(byActor), len(byText))
	}
	page, next, _ := audit.List(ctx, pool, audit.Filter{Limit: 2})
	if len(page) != 2 || next == 0 {
		t.Fatal("paging must return a cursor")
	}
	rest, next2, _ := audit.List(ctx, pool, audit.Filter{Limit: 2, Cursor: next})
	if len(rest) != 1 || next2 != 0 {
		t.Fatalf("second page: %d %d", len(rest), next2)
	}
	if err := w.Record(ctx, pool, audit.Event{}); err == nil {
		t.Fatal("an event without an action must be refused")
	}
}

func TestLogIsAppendOnlyAndChainDetectsTampering(t *testing.T) {
	pool := dbtest.Pool(t)
	ctx := context.Background()
	var w audit.Writer
	for i := 0; i < 5; i++ {
		if err := w.Record(ctx, pool, audit.Event{Actor: audit.System("t"), Action: "x.y", Detail: map[string]any{"i": i, "b": "z", "a": 1}}); err != nil {
			t.Fatal(err)
		}
	}
	if bad, err := audit.Verify(ctx, pool); err != nil || bad != 0 {
		t.Fatalf("intact chain: bad=%d err=%v", bad, err)
	}
	if _, err := pool.Exec(ctx, "UPDATE audit_events SET action='evil' WHERE id=2"); err == nil {
		t.Fatal("update must be refused")
	}
	if _, err := pool.Exec(ctx, "DELETE FROM audit_events WHERE id=2"); err == nil {
		t.Fatal("delete must be refused")
	}
	if _, err := pool.Exec(ctx, "TRUNCATE audit_events"); err == nil {
		t.Fatal("truncate must be refused")
	}
	// a privileged person who disables the trigger and edits a row is still caught by the chain
	tx, _ := pool.Begin(ctx)
	_, _ = tx.Exec(ctx, "ALTER TABLE audit_events DISABLE TRIGGER audit_events_no_update")
	_, _ = tx.Exec(ctx, "UPDATE audit_events SET action='tampered' WHERE id=3")
	_ = tx.Commit(ctx)
	if bad, _ := audit.Verify(ctx, pool); bad != 3 {
		t.Fatalf("tampered row 3 must be found, got %d", bad)
	}
}

func TestRecordInTransactionRollsBackWithTheChange(t *testing.T) {
	pool := dbtest.Pool(t)
	ctx := context.Background()
	tx, _ := pool.Begin(ctx)
	_ = audit.Writer{}.Record(ctx, tx, audit.Event{Actor: audit.System("t"), Action: "will.vanish"})
	_ = tx.Rollback(ctx)
	got, _, _ := audit.List(ctx, pool, audit.Filter{})
	if len(got) != 0 {
		t.Fatal("a rolled-back change must leave no audit row")
	}
}

func TestConcurrentWritersKeepOneChain(t *testing.T) {
	pool := dbtest.Pool(t)
	ctx := context.Background()
	done := make(chan error, 20)
	for i := 0; i < 20; i++ {
		go func() {
			done <- audit.Writer{}.Record(ctx, pool, audit.Event{Actor: audit.System("t"), Action: "race"})
		}()
	}
	for i := 0; i < 20; i++ {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if bad, err := audit.Verify(ctx, pool); err != nil || bad != 0 {
		t.Fatalf("concurrent writes broke the chain at %d: %v", bad, err)
	}
}

func TestCSVExport(t *testing.T) {
	pool := dbtest.Pool(t)
	ctx := context.Background()
	_ = audit.Writer{}.Record(ctx, pool, audit.Event{Actor: audit.Actor{Type: "user", ID: "1", Name: "Sam, Okafor"}, Action: "node.updated", TargetName: `sim "printer"`})
	var b bytes.Buffer
	if err := audit.WriteCSV(ctx, pool, audit.Filter{From: time.Now().Add(-time.Hour)}, &b); err != nil {
		t.Fatal(err)
	}
	s := b.String()
	if !strings.HasPrefix(s, "id,at,actor_type,actor,action") || !strings.Contains(s, `"Sam, Okafor"`) || !strings.Contains(s, `"sim ""printer"""`) {
		t.Fatalf("csv must quote commas and quotes: %s", s)
	}
}
