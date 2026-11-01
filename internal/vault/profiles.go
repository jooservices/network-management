package vault

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	"github.com/jooservices/network-management/internal/platform/crypto"
	"github.com/jooservices/network-management/internal/platform/secret"
)

// ProfileKinds are the protocols a profile can serve.
var ProfileKinds = []string{"snmp-v3", "snmp-v2c", "ssh", "hypervisor-api"}

// Profile is a credential the service itself uses to read devices. Its secret is never shown.
type Profile struct {
	ID        string         `json:"id"`
	Name      string         `json:"name"`
	Kind      string         `json:"kind"`
	ZoneScope string         `json:"zone_scope"`
	Priority  int            `json:"priority"`
	Username  string         `json:"username"`
	Params    map[string]any `json:"params"`
	RotatedAt time.Time      `json:"rotated_at"`
}

// ProfileInput creates a profile.
type ProfileInput struct {
	Name      string         `json:"name"`
	Kind      string         `json:"kind"`
	ZoneScope string         `json:"zone_scope"`
	Priority  int            `json:"priority"`
	Username  string         `json:"username"`
	Params    map[string]any `json:"params"`
	Secret    secret.Secret  `json:"secret"`
}

func profileAAD(id uuid.UUID) []byte { return []byte("profile:" + id.String()) }

func okKind(k string) bool {
	for _, x := range ProfileKinds {
		if x == k {
			return true
		}
	}
	return false
}

// Profiles lists profiles in the order they are tried.
func (s *Service) Profiles(ctx context.Context, p *identity.Principal) ([]Profile, error) {
	if !p.Can("credential.read") {
		return nil, apierr.Forbidden
	}
	rows, err := s.pool.Query(ctx, `SELECT id, name, kind, zone_scope, priority, username, params, rotated_at FROM credential_profiles ORDER BY priority, lower(name)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Profile{}
	for rows.Next() {
		var pr Profile
		var id uuid.UUID
		var raw []byte
		if err := rows.Scan(&id, &pr.Name, &pr.Kind, &pr.ZoneScope, &pr.Priority, &pr.Username, &raw, &pr.RotatedAt); err != nil {
			return nil, err
		}
		pr.ID = id.String()
		_ = json.Unmarshal(raw, &pr.Params)
		out = append(out, pr)
	}
	return out, rows.Err()
}

// CreateProfile adds a profile.
func (s *Service) CreateProfile(ctx context.Context, p *identity.Principal, in ProfileInput) (*Profile, error) {
	if !p.Can("credential.write") {
		return nil, apierr.Forbidden
	}
	in.Name = strings.TrimSpace(in.Name)
	v := &apierr.Validation{}
	if n := len([]rune(in.Name)); n == 0 || n > 60 {
		v.Add("name", "field_invalid", "The name must be 1 to 60 characters.")
	}
	if !okKind(in.Kind) {
		v.Add("kind", "field_invalid", "Choose snmp-v3, snmp-v2c, ssh or hypervisor-api.")
	}
	if !in.Secret.IsSet() {
		v.Add("secret", "field_required", "Enter the secret.")
	}
	if in.Priority < 0 || in.Priority > 10000 {
		v.Add("priority", "field_invalid", "The priority is a number from 0 to 10000. Lower is tried first.")
	}
	if !v.Empty() {
		return nil, v
	}
	if in.Priority == 0 {
		in.Priority = 100
	}
	id, _ := uuid.NewV7()
	e, err := crypto.Seal(s.kek, []byte(in.Secret.Reveal()), profileAAD(id))
	if err != nil {
		return nil, err
	}
	env, _ := e.Marshal()
	params, _ := json.Marshal(nilMap(in.Params))
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO credential_profiles (id, name, kind, zone_scope, priority, username, params, secret) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
		id, in.Name, in.Kind, in.ZoneScope, in.Priority, in.Username, params, env); err != nil {
		if strings.Contains(err.Error(), "credential_profiles_name_key") {
			return nil, apierr.Conflict("profile_name_taken", "That name is used", "Choose another profile name.")
		}
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "profile.created", TargetType: "profile", TargetID: id.String(), TargetName: in.Name, Detail: map[string]any{"kind": in.Kind}}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &Profile{ID: id.String(), Name: in.Name, Kind: in.Kind, ZoneScope: in.ZoneScope, Priority: in.Priority, Username: in.Username, Params: nilMap(in.Params), RotatedAt: s.now()}, nil
}

func nilMap(m map[string]any) map[string]any {
	if m == nil {
		return map[string]any{}
	}
	return m
}

// DeleteProfile removes a profile.
func (s *Service) DeleteProfile(ctx context.Context, p *identity.Principal, id string) error {
	if !p.Can("credential.write") {
		return apierr.Forbidden
	}
	pid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var name string
	if err := tx.QueryRow(ctx, `DELETE FROM credential_profiles WHERE id=$1 RETURNING name`, pid).Scan(&name); err != nil {
		return apierr.NotFound
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "profile.deleted", TargetType: "profile", TargetID: id, TargetName: name}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ReorderProfiles sets the order profiles are tried in from the list of ids, first to last.
func (s *Service) ReorderProfiles(ctx context.Context, p *identity.Principal, ids []string) error {
	if !p.Can("credential.write") {
		return apierr.Forbidden
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	for i, id := range ids {
		pid, err := uuid.Parse(id)
		if err != nil {
			return apierr.NotFound
		}
		tag, err := tx.Exec(ctx, `UPDATE credential_profiles SET priority=$2 WHERE id=$1`, pid, (i+1)*10)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return apierr.NotFound
		}
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "profile.reordered", TargetType: "profile", TargetName: "profiles"}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ProfileSecret returns a profile's secret to the service's own collectors (never over HTTP).
func (s *Service) ProfileSecret(ctx context.Context, id uuid.UUID, purpose string) (secret.Secret, error) {
	var env []byte
	var name string
	if err := s.pool.QueryRow(ctx, `SELECT secret, name FROM credential_profiles WHERE id=$1`, id).Scan(&env, &name); err != nil {
		return secret.Secret{}, apierr.NotFound
	}
	e, err := crypto.ParseEnvelope(env)
	if err != nil {
		return secret.Secret{}, err
	}
	pt, err := crypto.Open(s.kek, e, profileAAD(id))
	if err != nil {
		return secret.Secret{}, err
	}
	_ = s.audit.Record(ctx, s.pool, audit.Event{Actor: audit.System("collector"), Action: "profile.used", TargetType: "profile", TargetID: id.String(), TargetName: name, Detail: map[string]any{"purpose": purpose}})
	return secret.New(string(pt)), nil
}

// RotateKEK re-wraps every sealed secret from the old key to the new one. It can be stopped and started again: rows already on the
// new key are skipped. It returns how many envelopes it moved. The data itself is not touched.
func (s *Service) RotateKEK(ctx context.Context, oldKEK, newKEK *crypto.KEK, progress func(done int)) (int, error) {
	type target struct {
		table, idCol, col string
		aad               func(id string, extra int) []byte
		verCol            string
	}
	moved := 0
	targets := []target{
		{table: "credentials", idCol: "id", col: "secret", verCol: "version", aad: func(id string, v int) []byte { return []byte("credential:" + id + ":v" + itoa(v)) }},
		{table: "credential_profiles", idCol: "id", col: "secret", aad: func(id string, _ int) []byte { return []byte("profile:" + id) }},
		{table: "users", idCol: "id", col: "totp_secret", aad: func(id string, _ int) []byte { return []byte(id) }},
	}
	for _, t := range targets {
		sel := `SELECT ` + t.idCol + `::text, ` + t.col
		if t.verCol != "" {
			sel += `, ` + t.verCol
		} else {
			sel += `, 0`
		}
		sel += ` FROM ` + t.table + ` WHERE ` + t.col + ` IS NOT NULL AND convert_from(` + t.col + `, 'UTF8')::jsonb->>'kek' = $1`
		for {
			rows, err := s.pool.Query(ctx, sel+` LIMIT 100`, oldKEK.ID)
			if err != nil {
				return moved, err
			}
			type row struct {
				id  string
				env []byte
				ver int
			}
			var batch []row
			for rows.Next() {
				var r row
				if err := rows.Scan(&r.id, &r.env, &r.ver); err != nil {
					rows.Close()
					return moved, err
				}
				batch = append(batch, r)
			}
			rows.Close()
			if len(batch) == 0 {
				break
			}
			for _, r := range batch {
				e, err := crypto.ParseEnvelope(r.env)
				if err != nil {
					return moved, err
				}
				ne, err := crypto.Rewrap(oldKEK, newKEK, e)
				if err != nil {
					return moved, err
				}
				nb, _ := ne.Marshal()
				if _, err := s.pool.Exec(ctx, `UPDATE `+t.table+` SET `+t.col+`=$2 WHERE `+t.idCol+`::text=$1`, r.id, nb); err != nil {
					return moved, err
				}
				moved++
			}
			if progress != nil {
				progress(moved)
			}
		}
	}
	// version history is sealed too
	for {
		rows, err := s.pool.Query(ctx, `SELECT credential_id::text, version, secret FROM credential_versions WHERE convert_from(secret,'UTF8')::jsonb->>'kek' = $1 LIMIT 100`, oldKEK.ID)
		if err != nil {
			return moved, err
		}
		type vr struct {
			id  string
			ver int
			env []byte
		}
		var batch []vr
		for rows.Next() {
			var r vr
			if err := rows.Scan(&r.id, &r.ver, &r.env); err != nil {
				rows.Close()
				return moved, err
			}
			batch = append(batch, r)
		}
		rows.Close()
		if len(batch) == 0 {
			break
		}
		for _, r := range batch {
			e, err := crypto.ParseEnvelope(r.env)
			if err != nil {
				return moved, err
			}
			ne, err := crypto.Rewrap(oldKEK, newKEK, e)
			if err != nil {
				return moved, err
			}
			nb, _ := ne.Marshal()
			if _, err := s.pool.Exec(ctx, `UPDATE credential_versions SET secret=$3 WHERE credential_id::text=$1 AND version=$2`, r.id, r.ver, nb); err != nil {
				return moved, err
			}
			moved++
		}
	}
	_ = s.audit.Record(ctx, s.pool, audit.Event{Actor: audit.System("vault"), Action: "vault.kek.rotated", TargetType: "vault", TargetName: "vault", Detail: map[string]any{"from": oldKEK.ID, "to": newKEK.ID, "envelopes": moved}})
	return moved, nil
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}
