package settings

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
)

// Source says where the effective value comes from.
type Source string

const (
	FromDefault Source = "default"
	FromCustom  Source = "custom" // changed in the UI
	FromServer  Source = "server" // pinned by NETMGMT_SETTING_* in the server environment; read-only in the UI
)

// Item is a setting with its current value.
type Item struct {
	Def
	Value    any    `json:"value"`
	Source   Source `json:"source"`
	Editable bool   `json:"editable"`
}

// Service reads and changes settings.
type Service struct {
	pool  *pgxpool.Pool
	audit audit.Writer
	env   func(string) string
}

// New returns a Service. The server environment is read through os.Getenv.
func New(pool *pgxpool.Pool) *Service { return &Service{pool: pool, env: os.Getenv} }

// EnvName is the environment variable that pins a setting, for example NETMGMT_SETTING_STATUS_CHECK_INTERVAL_SECONDS.
func EnvName(key string) string {
	return "NETMGMT_SETTING_" + strings.ToUpper(strings.NewReplacer(".", "_", "-", "_").Replace(key))
}

// orgID is the organisation's id, or "" before setup has created one: until then every setting has its default.
func (s *Service) orgID(ctx context.Context) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, `SELECT id::text FROM orgs ORDER BY created_at LIMIT 1`).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return id, err
}

func (s *Service) pinned(d Def) (any, bool) {
	raw := s.env(EnvName(d.Key))
	if raw == "" {
		return nil, false
	}
	var v any = raw
	switch d.Kind {
	case Int:
		i, err := strconv.Atoi(raw)
		if err != nil {
			return nil, false
		}
		v = float64(i)
	case Bool:
		b, err := strconv.ParseBool(raw)
		if err != nil {
			return nil, false
		}
		v = b
	}
	if out, bad := d.check(v); bad == "" {
		return out, true
	}
	return nil, false // an invalid server value is ignored rather than breaking the app
}

func (s *Service) stored(ctx context.Context, org string) (map[string]any, error) {
	if org == "" {
		return map[string]any{}, nil
	}
	rows, err := s.pool.Query(ctx, `SELECT key, value FROM settings WHERE org_id=$1`, org)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]any{}
	for rows.Next() {
		var k string
		var raw []byte
		if err := rows.Scan(&k, &raw); err != nil {
			return nil, err
		}
		var v any
		if json.Unmarshal(raw, &v) == nil {
			out[k] = v
		}
	}
	return out, rows.Err()
}

func (s *Service) resolve(d Def, stored map[string]any) Item {
	if v, ok := s.pinned(d); ok {
		return Item{Def: d, Value: v, Source: FromServer}
	}
	if v, ok := stored[d.Key]; ok {
		if out, bad := d.check(v); bad == "" {
			return Item{Def: d, Value: out, Source: FromCustom, Editable: true}
		}
	}
	return Item{Def: d, Value: d.Default, Source: FromDefault, Editable: true}
}

// All returns every setting in registry order.
func (s *Service) All(ctx context.Context) ([]Item, error) {
	org, err := s.orgID(ctx)
	if err != nil {
		return nil, err
	}
	st, err := s.stored(ctx, org)
	if err != nil {
		return nil, err
	}
	out := make([]Item, 0, len(Registry))
	for _, d := range Registry {
		out = append(out, s.resolve(d, st))
	}
	return out, nil
}

// Get returns one effective value. It panics on an unknown key: that is a programming error, not user input.
func (s *Service) Get(ctx context.Context, key string) (any, error) {
	d, ok := byKey[key]
	if !ok {
		panic("settings: unknown key " + key)
	}
	org, err := s.orgID(ctx)
	if err != nil {
		return nil, err
	}
	st, err := s.stored(ctx, org)
	if err != nil {
		return nil, err
	}
	return s.resolve(d, st).Value, nil
}

// Int is Get for integer settings.
func (s *Service) Int(ctx context.Context, key string) (int, error) {
	v, err := s.Get(ctx, key)
	if err != nil {
		return 0, err
	}
	i, _ := v.(int)
	return i, nil
}

// Update applies several changes at once, all or nothing. A nil value resets the setting to its default.
func (s *Service) Update(ctx context.Context, p *identity.Principal, changes map[string]any) ([]Item, error) {
	org, err := s.orgID(ctx)
	if err != nil {
		return nil, err
	}
	if org == "" {
		return nil, apierr.Conflict("setup_required", "Setup is not finished", "Finish the first-run setup before changing settings.")
	}
	bad := &apierr.Validation{}
	clean := map[string]any{}
	for k, v := range changes {
		d, ok := byKey[k]
		if !ok {
			bad.Add("values."+k, "unknown_setting", "There is no such setting.")
			continue
		}
		if _, pinned := s.pinned(d); pinned {
			return nil, apierr.Conflict("setting_set_by_server", "Set by server config", "This value is fixed by the server configuration ("+EnvName(k)+"). Change it there.")
		}
		if v == nil {
			clean[k] = nil
			continue
		}
		out, msg := d.check(v)
		if msg != "" {
			bad.Add("values."+k, "invalid_value", msg)
			continue
		}
		clean[k] = out
	}
	if !bad.Empty() {
		return nil, bad
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	st, err := s.stored(ctx, org)
	if err != nil {
		return nil, err
	}
	before := map[string]any{}
	after := map[string]any{}
	for _, d := range Registry {
		before[d.Key] = s.resolve(d, st).Value
	}
	for k, v := range clean {
		if v == nil {
			delete(st, k)
		} else {
			st[k] = v
		}
	}
	for _, d := range Registry {
		after[d.Key] = s.resolve(d, st).Value
	}
	// rules that involve more than one setting
	if after["discovery.review_confidence"].(int) >= after["discovery.auto_accept_confidence"].(int) {
		return nil, apierr.Field("values.discovery.review_confidence", "invalid_value", "The review threshold must be lower than the auto-accept threshold.")
	}
	if after["security.session_idle_minutes"].(int) > after["security.session_absolute_hours"].(int)*60 {
		return nil, apierr.Field("values.security.session_idle_minutes", "invalid_value", "The idle timeout cannot be longer than the absolute session limit.")
	}
	changed := map[string]any{}
	for k, v := range clean {
		if v == nil {
			if _, err := tx.Exec(ctx, `DELETE FROM settings WHERE org_id=$1 AND key=$2`, org, k); err != nil {
				return nil, err
			}
		} else {
			raw, _ := json.Marshal(v)
			if _, err := tx.Exec(ctx, `INSERT INTO settings (org_id,key,value,updated_by) VALUES ($1,$2,$3,$4)
				ON CONFLICT (org_id,key) DO UPDATE SET value=EXCLUDED.value, updated_at=now(), updated_by=EXCLUDED.updated_by`, org, k, raw, p.Name); err != nil {
				return nil, err
			}
		}
		if before[k] != after[k] {
			changed[k] = map[string]any{"from": before[k], "to": after[k]}
		}
	}
	if len(changed) > 0 {
		if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "settings.updated", TargetType: "org", TargetID: org, Detail: map[string]any{"changed": changed}}); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.All(ctx)
}

// WithEnv replaces how server-pinned values are looked up (tests use it; the default is os.Getenv).
func (s *Service) WithEnv(get func(string) string) *Service { s.env = get; return s }

// Bool is Get for on/off settings.
func (s *Service) Bool(ctx context.Context, key string) (bool, error) {
	v, err := s.Get(ctx, key)
	if err != nil {
		return false, err
	}
	b, _ := v.(bool)
	return b, nil
}
