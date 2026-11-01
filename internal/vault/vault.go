// Package vault stores the passwords and keys of devices, encrypted, and shows them only to people who give a reason and a fresh
// authenticator code. A secret never appears in a list, a log, an audit entry or an error.
package vault

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	"github.com/jooservices/network-management/internal/platform/crypto"
	"github.com/jooservices/network-management/internal/platform/secret"
	"github.com/jooservices/network-management/internal/status"
)

// Kinds of credential.
var Kinds = []string{"ssh", "web", "snmp-v3", "snmp-v2c", "api"}

// RotationDueDays is how old a secret may get before it is flagged.
const RotationDueDays = 90

// Service is the vault.
type Service struct {
	pool   *pgxpool.Pool
	kek    *crypto.KEK
	ident  *identity.Service
	audit  audit.Writer
	now    func() time.Time
	mu     sync.Mutex
	reveal map[string][]time.Time // per person: when they revealed lately (rate limit)
	// RevealPerMinute is how many secrets one person may reveal per minute (default 5).
	RevealPerMinute int
	// Prober answers the "test this profile" button. Optional.
	Prober status.Prober
}

// New returns the vault. now may be nil.
func New(pool *pgxpool.Pool, kek *crypto.KEK, ident *identity.Service, now func() time.Time) *Service {
	if now == nil {
		now = time.Now
	}
	return &Service{pool: pool, kek: kek, ident: ident, now: now, reveal: map[string][]time.Time{}, RevealPerMinute: 5}
}

// Credential is what lists show: everything except the secret.
type Credential struct {
	ID             string     `json:"id"`
	NodeID         string     `json:"node_id"`
	NodeName       string     `json:"node_name"`
	Label          string     `json:"label"`
	Kind           string     `json:"kind"`
	Username       string     `json:"username"`
	Version        int        `json:"version"`
	CreatedAt      time.Time  `json:"created_at"`
	RotatedAt      time.Time  `json:"rotated_at"`
	AgeDays        int        `json:"age_days"`
	Overdue        bool       `json:"rotation_overdue"`
	LastRevealedAt *time.Time `json:"last_revealed_at"`
	LastRevealedBy string     `json:"last_revealed_by"`
	// Health lists what is wrong with the secret: weak, reused or expired. It is computed on the server; the secret itself is not sent.
	Health []string `json:"health"`
}

// Input creates a credential.
type Input struct {
	Label    string        `json:"label"`
	Kind     string        `json:"kind"`
	Username string        `json:"username"`
	Secret   secret.Secret `json:"secret"`
}

func aad(id uuid.UUID, version int) []byte {
	return []byte(fmt.Sprintf("credential:%s:v%d", id, version))
}

func (s *Service) sealSecret(sec secret.Secret, id uuid.UUID, version int) ([]byte, error) {
	e, err := crypto.Seal(s.kek, []byte(sec.Reveal()), aad(id, version))
	if err != nil {
		return nil, err
	}
	return e.Marshal()
}

func (s *Service) openSecret(b []byte, id uuid.UUID, version int) (secret.Secret, error) {
	e, err := crypto.ParseEnvelope(b)
	if err != nil {
		return secret.Secret{}, err
	}
	pt, err := crypto.Open(s.kek, e, aad(id, version))
	if err != nil {
		return secret.Secret{}, err
	}
	return secret.New(string(pt)), nil
}

func validKind(k string) bool {
	for _, x := range Kinds {
		if x == k {
			return true
		}
	}
	return false
}

func validate(in Input, needSecret bool) *apierr.Validation {
	v := &apierr.Validation{}
	if n := len([]rune(strings.TrimSpace(in.Label))); n == 0 || n > 60 {
		v.Add("label", "field_invalid", "The label must be 1 to 60 characters.")
	}
	if !validKind(in.Kind) {
		v.Add("kind", "field_invalid", "Choose ssh, web, snmp-v3, snmp-v2c or api.")
	}
	if len(in.Username) > 100 {
		v.Add("username", "field_invalid", "The username is up to 100 characters.")
	}
	if needSecret {
		if !in.Secret.IsSet() {
			v.Add("secret", "field_required", "Enter the secret.")
		} else if len(in.Secret.Reveal()) > 4096 {
			v.Add("secret", "field_invalid", "The secret is up to 4096 characters.")
		}
	}
	return v
}

func (s *Service) nodeZone(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, nodeID uuid.UUID) (name, zone string, err error) {
	err = q.QueryRow(ctx, `SELECT n.name, z.name FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.id=$1`, nodeID).Scan(&name, &zone)
	if err != nil {
		return "", "", apierr.NotFound
	}
	return name, zone, nil
}

const credCols = `c.id, c.node_id, n.name, c.label, c.kind, c.username, c.version, c.created_at, c.rotated_at, c.last_revealed_at, c.last_revealed_by`

func (s *Service) scan(r pgx.Row) (Credential, error) {
	var c Credential
	var id, nid uuid.UUID
	if err := r.Scan(&id, &nid, &c.NodeName, &c.Label, &c.Kind, &c.Username, &c.Version, &c.CreatedAt, &c.RotatedAt, &c.LastRevealedAt, &c.LastRevealedBy); err != nil {
		return c, err
	}
	c.ID, c.NodeID = id.String(), nid.String()
	c.AgeDays = int(s.now().Sub(c.RotatedAt).Hours() / 24)
	c.Overdue = c.AgeDays > RotationDueDays
	c.Health = []string{}
	return c, nil
}

// ForNode lists the credentials of one node (no secrets).
func (s *Service) ForNode(ctx context.Context, p *identity.Principal, nodeID string) ([]Credential, error) {
	nid, err := uuid.Parse(nodeID)
	if err != nil {
		return nil, apierr.NotFound
	}
	_, zone, err := s.nodeZone(ctx, s.pool, nid)
	if err != nil || !p.CanIn("credential.read", zone) {
		return nil, apierr.NotFound
	}
	rows, err := s.pool.Query(ctx, `SELECT `+credCols+` FROM credentials c JOIN nodes n ON n.id=c.node_id WHERE c.node_id=$1 ORDER BY lower(c.label)`, nid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Credential{}
	for rows.Next() {
		c, err := s.scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, s.attachHealth(ctx, out)
}

// Create stores a new credential on a node.
func (s *Service) Create(ctx context.Context, p *identity.Principal, nodeID string, in Input) (*Credential, error) {
	nid, err := uuid.Parse(nodeID)
	if err != nil {
		return nil, apierr.NotFound
	}
	in.Label, in.Username = strings.TrimSpace(in.Label), strings.TrimSpace(in.Username)
	if v := validate(in, true); !v.Empty() {
		return nil, v
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	name, zone, err := s.nodeZone(ctx, tx, nid)
	if err != nil {
		return nil, err
	}
	if !p.CanIn("credential.write", zone) {
		return nil, apierr.Forbidden
	}
	id, _ := uuid.NewV7()
	env, err := s.sealSecret(in.Secret, id, 1)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO credentials (id, node_id, label, kind, username, secret) VALUES ($1,$2,$3,$4,$5,$6)`, id, nid, in.Label, in.Kind, in.Username, env); err != nil {
		if strings.Contains(err.Error(), "credentials_node_") {
			return nil, apierr.Conflict("credential_label_taken", "That label is used on this device", "Choose another label, or rotate the existing credential.")
		}
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO credential_versions (credential_id, version, secret, created_by) VALUES ($1,1,$2,$3)`, id, env, p.Name); err != nil {
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "credential.created", TargetType: "node", TargetID: nodeID, TargetName: name, Detail: map[string]any{"label": in.Label, "kind": in.Kind}}); err != nil {
		return nil, err
	}
	c, err := s.scan(tx.QueryRow(ctx, `SELECT `+credCols+` FROM credentials c JOIN nodes n ON n.id=c.node_id WHERE c.id=$1`, id))
	if err != nil {
		return nil, err
	}
	return &c, tx.Commit(ctx)
}

func (s *Service) load(ctx context.Context, tx pgx.Tx, id string) (uuid.UUID, uuid.UUID, string, string, string, int, error) {
	cid, err := uuid.Parse(id)
	if err != nil {
		return uuid.Nil, uuid.Nil, "", "", "", 0, apierr.NotFound
	}
	var nid uuid.UUID
	var label, nname, zone string
	var version int
	if err := tx.QueryRow(ctx, `SELECT c.node_id, c.label, n.name, z.name, c.version FROM credentials c JOIN nodes n ON n.id=c.node_id JOIN zones z ON z.id=n.zone_id WHERE c.id=$1 FOR UPDATE OF c`, cid).Scan(&nid, &label, &nname, &zone, &version); err != nil {
		return uuid.Nil, uuid.Nil, "", "", "", 0, apierr.NotFound
	}
	return cid, nid, label, nname, zone, version, nil
}

// Update changes the label or username without touching the secret.
func (s *Service) Update(ctx context.Context, p *identity.Principal, id string, label, username *string) (*Credential, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	cid, nid, curLabel, nname, zone, _, err := s.load(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	if !p.CanIn("credential.write", zone) {
		return nil, apierr.Forbidden
	}
	if label != nil {
		l := strings.TrimSpace(*label)
		if n := len([]rune(l)); n == 0 || n > 60 {
			return nil, apierr.Field("label", "field_invalid", "The label must be 1 to 60 characters.")
		}
		curLabel = l
	}
	if username != nil {
		if _, err := tx.Exec(ctx, `UPDATE credentials SET username=$2 WHERE id=$1`, cid, strings.TrimSpace(*username)); err != nil {
			return nil, err
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE credentials SET label=$2 WHERE id=$1`, cid, curLabel); err != nil {
		if strings.Contains(err.Error(), "credentials_node_") {
			return nil, apierr.Conflict("credential_label_taken", "That label is used on this device", "Choose another label.")
		}
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "credential.updated", TargetType: "node", TargetID: nid.String(), TargetName: nname, Detail: map[string]any{"label": curLabel}}); err != nil {
		return nil, err
	}
	c, err := s.scan(tx.QueryRow(ctx, `SELECT `+credCols+` FROM credentials c JOIN nodes n ON n.id=c.node_id WHERE c.id=$1`, cid))
	if err != nil {
		return nil, err
	}
	return &c, tx.Commit(ctx)
}

// Rotate replaces the secret with a new version. The old version stays in the history (sealed) so it can be restored.
func (s *Service) Rotate(ctx context.Context, p *identity.Principal, id string, next secret.Secret, action string) (*Credential, error) {
	if !next.IsSet() {
		return nil, apierr.Field("secret", "field_required", "Enter the new secret.")
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	cid, nid, label, nname, zone, ver, err := s.load(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	if !p.CanIn("credential.write", zone) {
		return nil, apierr.Forbidden
	}
	ver++
	env, err := s.sealSecret(next, cid, ver)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE credentials SET secret=$2, version=$3, rotated_at=now() WHERE id=$1`, cid, env, ver); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO credential_versions (credential_id, version, secret, created_by) VALUES ($1,$2,$3,$4)`, cid, ver, env, p.Name); err != nil {
		return nil, err
	}
	if action == "" {
		action = "credential.rotated"
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: action, TargetType: "node", TargetID: nid.String(), TargetName: nname, Detail: map[string]any{"label": label, "version": ver}}); err != nil {
		return nil, err
	}
	c, err := s.scan(tx.QueryRow(ctx, `SELECT `+credCols+` FROM credentials c JOIN nodes n ON n.id=c.node_id WHERE c.id=$1`, cid))
	if err != nil {
		return nil, err
	}
	return &c, tx.Commit(ctx)
}

// Version is one entry of a credential's history.
type Version struct {
	Version   int       `json:"version"`
	CreatedAt time.Time `json:"created_at"`
	CreatedBy string    `json:"created_by"`
	Current   bool      `json:"current"`
}

// Versions lists the history of a credential. Secrets are not included.
func (s *Service) Versions(ctx context.Context, p *identity.Principal, id string) ([]Version, error) {
	cid, err := uuid.Parse(id)
	if err != nil {
		return nil, apierr.NotFound
	}
	var zone string
	var cur int
	if err := s.pool.QueryRow(ctx, `SELECT z.name, c.version FROM credentials c JOIN nodes n ON n.id=c.node_id JOIN zones z ON z.id=n.zone_id WHERE c.id=$1`, cid).Scan(&zone, &cur); err != nil || !p.CanIn("credential.read", zone) {
		return nil, apierr.NotFound
	}
	rows, err := s.pool.Query(ctx, `SELECT version, created_at, created_by FROM credential_versions WHERE credential_id=$1 ORDER BY version DESC`, cid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Version{}
	for rows.Next() {
		var v Version
		if err := rows.Scan(&v.Version, &v.CreatedAt, &v.CreatedBy); err != nil {
			return nil, err
		}
		v.Current = v.Version == cur
		out = append(out, v)
	}
	return out, rows.Err()
}

// Restore makes an old version the newest one (the history only grows). Only an Owner (vault.admin) may do it.
func (s *Service) Restore(ctx context.Context, p *identity.Principal, id string, version int) (*Credential, error) {
	if !p.Can("vault.admin") {
		return nil, apierr.Forbidden
	}
	cid, err := uuid.Parse(id)
	if err != nil {
		return nil, apierr.NotFound
	}
	var env []byte
	if err := s.pool.QueryRow(ctx, `SELECT secret FROM credential_versions WHERE credential_id=$1 AND version=$2`, cid, version).Scan(&env); err != nil {
		return nil, apierr.NotFound
	}
	sec, err := s.openSecret(env, cid, version)
	if err != nil {
		return nil, err
	}
	return s.Rotate(ctx, p, id, sec, "credential.restored")
}

// Delete destroys a credential and its whole history.
func (s *Service) Delete(ctx context.Context, p *identity.Principal, id string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	cid, nid, label, nname, zone, _, err := s.load(ctx, tx, id)
	if err != nil {
		return err
	}
	if !p.CanIn("credential.write", zone) {
		return apierr.Forbidden
	}
	if _, err := tx.Exec(ctx, `DELETE FROM credentials WHERE id=$1`, cid); err != nil {
		return err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "credential.deleted", TargetType: "node", TargetID: nid.String(), TargetName: nname, Detail: map[string]any{"label": label}}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ErrLocked is returned when the vault page is used without a recent authenticator code.
var ErrLocked = apierr.New(423, "vault_locked", "The vault is locked", "Enter your authenticator code to unlock the vault.")

// ErrRevealRate is returned when someone reveals too many secrets too quickly.
var ErrRevealRate = apierr.New(429, "reveal_rate_limited", "Too many reveals", "You revealed several secrets in the last minute. Wait a moment and try again.")

func (s *Service) allowReveal(user string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	keep := s.reveal[user][:0]
	for _, t := range s.reveal[user] {
		if now.Sub(t) < time.Minute {
			keep = append(keep, t)
		}
	}
	if len(keep) >= s.RevealPerMinute {
		s.reveal[user] = keep
		return false
	}
	s.reveal[user] = append(keep, now)
	return true
}

// Reveal returns the secret after checking permission, a reason and a fresh authenticator code. Every reveal is audited with its reason.
func (s *Service) Reveal(ctx context.Context, p *identity.Principal, id, reason, code string) (secret.Secret, error) {
	cid, err := uuid.Parse(id)
	if err != nil {
		return secret.Secret{}, apierr.NotFound
	}
	reason = strings.TrimSpace(reason)
	var nid uuid.UUID
	var label, nname, zone string
	var ver int
	var env []byte
	if err := s.pool.QueryRow(ctx, `SELECT c.node_id, c.label, n.name, z.name, c.version, c.secret FROM credentials c JOIN nodes n ON n.id=c.node_id JOIN zones z ON z.id=n.zone_id WHERE c.id=$1`, cid).Scan(&nid, &label, &nname, &zone, &ver, &env); err != nil {
		return secret.Secret{}, apierr.NotFound
	}
	if !p.CanIn("credential.reveal", zone) {
		return secret.Secret{}, apierr.Forbidden
	}
	if len([]rune(reason)) < 5 {
		return secret.Secret{}, apierr.Field("reason", "reason_required", "Enter a reason of at least 5 characters. It is kept in the audit log.")
	}
	if !s.allowReveal(p.UserID) {
		return secret.Secret{}, ErrRevealRate
	}
	if err := s.ident.StepUp(ctx, p, code); err != nil {
		if errors.Is(err, identity.ErrTOTPInvalid) {
			_ = s.audit.Record(ctx, s.pool, audit.Event{Actor: p.Actor(), Action: "credential.reveal.denied", TargetType: "node", TargetID: nid.String(), TargetName: nname, Detail: map[string]any{"label": label, "reason": "bad_code"}})
			return secret.Secret{}, apierr.Field("totp_code", "totp_invalid", "That code is not valid, or it was already used. Wait for the next one.")
		}
		return secret.Secret{}, err
	}
	sec, err := s.openSecret(env, cid, ver)
	if err != nil {
		return secret.Secret{}, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return secret.Secret{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE credentials SET last_revealed_at=now(), last_revealed_by=$2 WHERE id=$1`, cid, p.Name); err != nil {
		return secret.Secret{}, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "credential.revealed", TargetType: "node", TargetID: nid.String(), TargetName: nname, Detail: map[string]any{"label": label, "reason": reason}}); err != nil {
		return secret.Secret{}, err
	}
	return sec, tx.Commit(ctx)
}

// Use is the broker for the service's own collectors: it returns a secret for a scan or a sync without a person present.
// It is a Go call only; no HTTP route reaches it. Every use is audited.
func (s *Service) Use(ctx context.Context, id uuid.UUID, purpose string) (secret.Secret, error) {
	var ver int
	var env []byte
	var nname, label string
	if err := s.pool.QueryRow(ctx, `SELECT c.version, c.secret, n.name, c.label FROM credentials c JOIN nodes n ON n.id=c.node_id WHERE c.id=$1`, id).Scan(&ver, &env, &nname, &label); err != nil {
		return secret.Secret{}, apierr.NotFound
	}
	sec, err := s.openSecret(env, id, ver)
	if err != nil {
		return secret.Secret{}, err
	}
	_ = s.audit.Record(ctx, s.pool, audit.Event{Actor: audit.System("collector"), Action: "credential.used", TargetType: "node", TargetName: nname, Detail: map[string]any{"label": label, "purpose": purpose}})
	return sec, nil
}

// Status is what the vault page header shows.
type Status struct {
	Unlocked      bool       `json:"unlocked"`
	UnlockedUntil *time.Time `json:"unlocked_until"`
	KEKID         string     `json:"kek_id"`
	Credentials   int        `json:"credentials"`
	Overdue       int        `json:"rotation_overdue"`
	LastRevealAt  *time.Time `json:"last_reveal_at"`
}

// Status describes the vault for the caller's session.
func (s *Service) Status(ctx context.Context, p *identity.Principal) (*Status, error) {
	st := &Status{KEKID: s.kek.ID}
	if until := s.ident.VaultUnlockedUntil(ctx, p); !until.IsZero() {
		st.Unlocked, st.UnlockedUntil = true, &until
	}
	err := s.pool.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE rotated_at < now() - make_interval(days => $1)), max(last_revealed_at) FROM credentials`, RotationDueDays).Scan(&st.Credentials, &st.Overdue, &st.LastRevealAt)
	return st, err
}

// All lists every credential the caller may read. The vault page needs it to be unlocked.
func (s *Service) All(ctx context.Context, p *identity.Principal) ([]Credential, error) {
	if s.ident.VaultUnlockedUntil(ctx, p).IsZero() {
		return nil, ErrLocked
	}
	var zones []string
	if !p.Can("credential.read") {
		zones = []string{}
		for _, g := range p.Grants {
			if g.Permissions["credential.read"] && g.ScopeType == "zone" {
				zones = append(zones, g.ScopeValue)
			}
		}
	}
	rows, err := s.pool.Query(ctx, `SELECT `+credCols+` FROM credentials c JOIN nodes n ON n.id=c.node_id JOIN zones z ON z.id=n.zone_id WHERE n.archived_at IS NULL AND ($1::text[] IS NULL OR z.name = ANY($1)) ORDER BY lower(n.name), lower(c.label)`, zones)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Credential{}
	for rows.Next() {
		c, err := s.scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, s.attachHealth(ctx, out)
}
