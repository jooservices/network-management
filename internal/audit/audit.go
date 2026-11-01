// Package audit writes and reads the audit log: who did what, to what, and when. Rows can only be added, and each row carries
// the hash of the one before it.
package audit

import (
	"context"
	"crypto/sha256"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Actor says who did it.
type Actor struct {
	Type string // user, system, token
	ID   string
	Name string
}

// System is the actor for work the service does by itself.
func System(name string) Actor { return Actor{Type: "system", ID: name, Name: name} }

// Event is one audit entry. Detail must never contain secrets, passwords, codes or session ids.
type Event struct {
	Actor      Actor
	Action     string // for example node.created, auth.login.succeeded
	TargetType string
	TargetID   string
	TargetName string
	Detail     map[string]any
}

// Querier runs SQL inside the caller's transaction (or on a pool).
type Querier interface {
	Begin(ctx context.Context) (pgx.Tx, error)
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

// Writer adds events.
type Writer struct{}

// Record adds an event. Call it inside the same transaction as the change it describes, so both commit or neither does.
func (Writer) Record(ctx context.Context, q Querier, e Event) error {
	if e.Action == "" {
		return fmt.Errorf("audit: an event needs an action")
	}
	if e.Actor.Type == "" {
		e.Actor.Type = "system"
	}
	detail, err := json.Marshal(nonNil(e.Detail))
	if err != nil {
		return fmt.Errorf("audit: detail: %w", err)
	}
	// One writer at a time keeps the chain in order. Begin makes a real transaction on a pool and a savepoint inside one, so the
	// lock below is always held until the surrounding change commits.
	tx, err := q.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(7461001)`); err != nil {
		return err
	}
	var prev []byte
	if err := tx.QueryRow(ctx, `SELECT hash FROM audit_events ORDER BY id DESC LIMIT 1`).Scan(&prev); err != nil && err != pgx.ErrNoRows {
		return err
	}
	if prev == nil {
		prev = make([]byte, 32)
	}
	at := time.Now().UTC().Truncate(time.Microsecond)
	h := chain(prev, at, e, detail)
	if _, err := tx.Exec(ctx, `INSERT INTO audit_events (at, actor_type, actor_id, actor_name, action, target_type, target_id, target_name, detail, prev_hash, hash)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, at, e.Actor.Type, e.Actor.ID, e.Actor.Name, e.Action, e.TargetType, e.TargetID, e.TargetName, detail, prev, h); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func nonNil(m map[string]any) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	return m
}

func chain(prev []byte, at time.Time, e Event, detail []byte) []byte {
	h := sha256.New()
	for _, part := range []string{string(prev), at.Format(time.RFC3339Nano), e.Actor.Type, e.Actor.ID, e.Action, e.TargetType, e.TargetID, string(detail)} {
		h.Write([]byte(part))
		h.Write([]byte{0})
	}
	return h.Sum(nil)
}

// Entry is one stored event.
type Entry struct {
	ID         int64          `json:"id"`
	At         time.Time      `json:"at"`
	ActorType  string         `json:"actor_type"`
	ActorID    string         `json:"actor_id"`
	ActorName  string         `json:"actor_name"`
	Action     string         `json:"action"`
	TargetType string         `json:"target_type"`
	TargetID   string         `json:"target_id"`
	TargetName string         `json:"target_name"`
	Detail     map[string]any `json:"detail"`
}

// Filter narrows a listing. All fields are optional.
type Filter struct {
	Actor      string // matches actor id or name
	ActionLike string // prefix, for example "credential."
	TargetType string
	TargetID   string
	Text       string // matches target name, action and actor name
	From, To   time.Time
	Cursor     int64 // return entries with id below this value
	Limit      int
}

// List returns entries newest first and the cursor for the next page (0 when there is none).
func List(ctx context.Context, q Querier, f Filter) ([]Entry, int64, error) {
	if f.Limit <= 0 || f.Limit > 500 {
		f.Limit = 50
	}
	where := "TRUE"
	var args []any
	add := func(cond string, v any) {
		args = append(args, v)
		where += " AND " + fmt.Sprintf(cond, len(args))
	}
	if f.Actor != "" {
		add("(actor_id = $%d OR actor_name = $"+"%[1]d)", f.Actor)
	}
	if f.ActionLike != "" {
		add("action LIKE $%d", f.ActionLike+"%")
	}
	if f.TargetType != "" {
		add("target_type = $%d", f.TargetType)
	}
	if f.TargetID != "" {
		add("target_id = $%d", f.TargetID)
	}
	if f.Text != "" {
		add("(target_name ILIKE $%d OR action ILIKE $%[1]d OR actor_name ILIKE $%[1]d)", "%"+f.Text+"%")
	}
	if !f.From.IsZero() {
		add("at >= $%d", f.From)
	}
	if !f.To.IsZero() {
		add("at < $%d", f.To)
	}
	if f.Cursor > 0 {
		add("id < $%d", f.Cursor)
	}
	args = append(args, f.Limit+1)
	rows, err := q.Query(ctx, `SELECT id, at, actor_type, actor_id, actor_name, action, target_type, target_id, target_name, detail FROM audit_events WHERE `+where+
		` ORDER BY id DESC LIMIT $`+strconv.Itoa(len(args)), args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	var out []Entry
	for rows.Next() {
		var e Entry
		var d []byte
		if err := rows.Scan(&e.ID, &e.At, &e.ActorType, &e.ActorID, &e.ActorName, &e.Action, &e.TargetType, &e.TargetID, &e.TargetName, &d); err != nil {
			return nil, 0, err
		}
		_ = json.Unmarshal(d, &e.Detail)
		out = append(out, e)
	}
	var next int64
	if len(out) > f.Limit {
		out = out[:f.Limit]
		next = out[len(out)-1].ID
	}
	return out, next, rows.Err()
}

// WriteCSV writes every entry matching f (ignoring paging) as CSV, newest first.
func WriteCSV(ctx context.Context, q Querier, f Filter, w io.Writer) error {
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"id", "at", "actor_type", "actor", "action", "target_type", "target", "detail"})
	f.Limit = 500
	for {
		page, next, err := List(ctx, q, f)
		if err != nil {
			return err
		}
		for _, e := range page {
			d, _ := json.Marshal(e.Detail)
			_ = cw.Write([]string{strconv.FormatInt(e.ID, 10), e.At.Format(time.RFC3339), e.ActorType, e.ActorName, e.Action, e.TargetType, e.TargetName, string(d)})
		}
		if next == 0 {
			break
		}
		f.Cursor = next
	}
	cw.Flush()
	return cw.Error()
}

// Verify walks the whole chain and returns the id of the first row that does not fit, or 0 when the log is intact.
func Verify(ctx context.Context, q Querier) (int64, error) {
	rows, err := q.Query(ctx, `SELECT id, at, actor_type, actor_id, action, target_type, target_id, detail, prev_hash, hash FROM audit_events ORDER BY id`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	prev := make([]byte, 32)
	for rows.Next() {
		var id int64
		var at time.Time
		var e Event
		var d, ph, hh []byte
		if err := rows.Scan(&id, &at, &e.Actor.Type, &e.Actor.ID, &e.Action, &e.TargetType, &e.TargetID, &d, &ph, &hh); err != nil {
			return 0, err
		}
		// jsonb may reorder keys; re-encode canonically before hashing, exactly as Record did through json.Marshal of a map.
		var m map[string]any
		_ = json.Unmarshal(d, &m)
		canon, _ := json.Marshal(nonNil(m))
		if hex.EncodeToString(ph) != hex.EncodeToString(prev) || hex.EncodeToString(chain(ph, at.UTC().Truncate(time.Microsecond), e, canon)) != hex.EncodeToString(hh) {
			return id, nil
		}
		prev = hh
	}
	return 0, rows.Err()
}
