package identity

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

// API tokens let scripts call the API without a person's password. A token holds a list of permissions (never a role); what a
// request may do is that list intersected with what its owner can do right now.

// Token errors, mapped to 401 by Protect.
var (
	ErrTokenInvalid = errors.New("token_invalid")
	ErrTokenExpired = errors.New("token_expired")
	ErrTokenRevoked = errors.New("token_revoked")
)

// NotGrantable are permissions a token can never hold in v1.
var NotGrantable = map[string]bool{"credential.reveal": true, "vault.reveal": true, "vault.admin": true, "tokens.manage": true}

const (
	tokenPrefix      = "nmt_"
	defaultTokenDays = 90
	maxTokenDays     = 365
)

// Token is a stored token without its value.
type Token struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	Prefix      string     `json:"prefix"`
	Permissions []string   `json:"permissions"`
	Zone        string     `json:"zone,omitempty"`
	ExpiresAt   *time.Time `json:"expires_at"`
	LastUsedAt  *time.Time `json:"last_used_at"`
	LastUsedIP  string     `json:"last_used_ip"`
	CreatedAt   time.Time  `json:"created_at"`
	RevokedAt   *time.Time `json:"revoked_at"`
	State       string     `json:"state"` // active, expired or revoked
	Owner       string     `json:"owner,omitempty"`
}

// TokenInput creates a token.
type TokenInput struct {
	Name          string   `json:"name"`
	Permissions   []string `json:"permissions"`
	Zone          string   `json:"zone"`
	ExpiresInDays int      `json:"expires_in_days"` // default 90, at most 365
	Never         bool     `json:"never"`           // no expiry; Owners only
}

func (p *Principal) isOwner() bool {
	for _, g := range p.Grants {
		if g.Role == "Owner" && g.ScopeType == "all" {
			return true
		}
	}
	return false
}

func tokenState(t *Token, now time.Time) {
	switch {
	case t.RevokedAt != nil:
		t.State = "revoked"
	case t.ExpiresAt != nil && !now.Before(*t.ExpiresAt):
		t.State = "expired"
	default:
		t.State = "active"
	}
}

// CreateToken makes a token for the caller and returns its value, which is never available again.
func (s *Service) CreateToken(ctx context.Context, p *Principal, in TokenInput) (*Token, string, error) {
	in.Name = strings.TrimSpace(in.Name)
	bad := &apierr.Validation{}
	if in.Name == "" || len(in.Name) > 80 {
		bad.Add("name", "required", "Enter a name of up to 80 characters.")
	}
	if len(in.Permissions) == 0 {
		bad.Add("permissions", "required", "Choose at least one permission.")
	}
	held := map[string]bool{}
	for _, k := range p.Permissions() {
		held[k] = true
	}
	seen := map[string]bool{}
	var perms []string
	for _, k := range in.Permissions {
		if seen[k] {
			continue
		}
		seen[k] = true
		switch {
		case NotGrantable[k]:
			return nil, "", apierr.New(422, "permission_not_grantable", "That permission cannot be given to a token", k+" is only available to a signed-in person.")
		case !held[k]:
			bad.Add("permissions", "permission_not_held", "You do not hold "+k+", so a token cannot have it.")
		default:
			perms = append(perms, k)
		}
	}
	sort.Strings(perms)
	days := in.ExpiresInDays
	if days == 0 {
		days = defaultTokenDays
	}
	if days < 0 || days > maxTokenDays {
		bad.Add("expires_in_days", "out_of_range", "Choose 1 to 365 days.")
	}
	if in.Never && !p.isOwner() {
		bad.Add("never", "never_not_allowed", "Only an Owner can create a token that never expires.")
	}
	if in.Zone != "" {
		var ok bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM zones WHERE name=$1)`, in.Zone).Scan(&ok); err != nil || !ok {
			bad.Add("zone", "unknown", "There is no zone with that name.")
		}
		if !p.Can("node.read") && !p.CanIn("node.read", in.Zone) {
			bad.Add("zone", "out_of_scope", "You have no access to that zone.")
		}
	}
	if !bad.Empty() {
		return nil, "", bad
	}
	raw, err := randomToken(30)
	if err != nil {
		return nil, "", err
	}
	value := tokenPrefix + raw
	now := s.now()
	t := &Token{ID: uuid.Must(uuid.NewV7()).String(), Name: in.Name, Prefix: value[:len(tokenPrefix)+4], Permissions: perms, Zone: in.Zone, CreatedAt: now.UTC()}
	if !in.Never {
		e := now.Add(time.Duration(days) * 24 * time.Hour).UTC()
		t.ExpiresAt = &e
	}
	scope, _ := json.Marshal(map[string]string{"zone": in.Zone})
	if in.Zone == "" {
		scope = []byte("{}")
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO api_tokens (id, org_id, user_id, name, prefix, hash, permissions, scope, expires_at, created_at)
		VALUES ($1, (SELECT id FROM orgs ORDER BY created_at LIMIT 1), $2, $3, $4, $5, $6, $7, $8, $9)`,
		t.ID, p.UserID, t.Name, t.Prefix, hashToken(value), perms, scope, t.ExpiresAt, t.CreatedAt); err != nil {
		return nil, "", err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "token.created", TargetType: "token", TargetID: t.ID, TargetName: t.Name,
		Detail: map[string]any{"permissions": perms, "zone": in.Zone, "expires_at": t.ExpiresAt}}); err != nil {
		return nil, "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, "", err
	}
	tokenState(t, now)
	return t, value, nil
}

// ListTokens returns the caller's tokens, or everyone's when all is true (needs users.write).
func (s *Service) ListTokens(ctx context.Context, p *Principal, all bool) ([]Token, error) {
	if all && !p.Can("users.write") {
		return nil, apierr.Forbidden
	}
	q := `SELECT t.id::text, t.name, t.prefix, t.permissions, coalesce(t.scope->>'zone',''), t.expires_at, t.last_used_at, t.last_used_ip, t.created_at, t.revoked_at, u.display_name
		FROM api_tokens t JOIN users u ON u.id = t.user_id`
	args := []any{}
	if !all {
		q += ` WHERE t.user_id = $1`
		args = append(args, p.UserID)
	}
	rows, err := s.pool.Query(ctx, q+` ORDER BY t.created_at DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := s.now()
	out := []Token{}
	for rows.Next() {
		var t Token
		if err := rows.Scan(&t.ID, &t.Name, &t.Prefix, &t.Permissions, &t.Zone, &t.ExpiresAt, &t.LastUsedAt, &t.LastUsedIP, &t.CreatedAt, &t.RevokedAt, &t.Owner); err != nil {
			return nil, err
		}
		if !all {
			t.Owner = ""
		}
		tokenState(&t, now)
		out = append(out, t)
	}
	return out, rows.Err()
}

// RevokeToken stops a token at once. People revoke their own tokens; revoking someone else's needs users.write.
func (s *Service) RevokeToken(ctx context.Context, p *Principal, id string) error {
	uid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	var owner, ownerName, name string
	if err := s.pool.QueryRow(ctx, `SELECT t.user_id::text, u.display_name, t.name FROM api_tokens t JOIN users u ON u.id=t.user_id WHERE t.id=$1`, uid).Scan(&owner, &ownerName, &name); err != nil {
		return apierr.NotFound
	}
	if owner != p.UserID && !p.Can("users.write") {
		return apierr.NotFound // not yours: do not reveal that it exists
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, `UPDATE api_tokens SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL`, uid, p.Name)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 1 {
		if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "token.revoked", TargetType: "token", TargetID: id, TargetName: name, Detail: map[string]any{"owner": ownerName}}); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func bearer(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if len(h) > 7 && strings.EqualFold(h[:7], "Bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return ""
}

// authenticateToken resolves a Bearer token to a principal that can do no more than the token lists and its owner can do now.
func (s *Service) authenticateToken(ctx context.Context, r *http.Request, value string) (*Principal, error) {
	if !strings.HasPrefix(value, tokenPrefix) {
		return nil, ErrTokenInvalid
	}
	var id, name string
	var uid uuid.UUID
	var perms []string
	var scope []byte
	var expires, revoked, lastUsed *time.Time
	if err := s.pool.QueryRow(ctx, `SELECT id::text, user_id, name, permissions, scope, expires_at, revoked_at, last_used_at FROM api_tokens WHERE hash=$1`, hashToken(value)).
		Scan(&id, &uid, &name, &perms, &scope, &expires, &revoked, &lastUsed); err != nil {
		return nil, ErrTokenInvalid
	}
	now := s.now()
	fail := func(err error, why string) (*Principal, error) {
		_ = s.audit.Record(ctx, s.pool, audit.Event{Actor: audit.Actor{Type: "token", ID: id, Name: name}, Action: "token.rejected", TargetType: "token", TargetID: id, TargetName: name, Detail: map[string]any{"reason": why}})
		return nil, err
	}
	if revoked != nil {
		return fail(ErrTokenRevoked, "revoked")
	}
	if expires != nil && !now.Before(*expires) {
		return fail(ErrTokenExpired, "expired")
	}
	p := &Principal{UserID: uid.String(), TokenID: id}
	if err := s.fillPrincipal(ctx, p, uid); err != nil {
		if errors.Is(err, ErrSessionRevoked) {
			return fail(ErrTokenRevoked, "owner_disabled")
		}
		return nil, err
	}
	var sc struct {
		Zone string `json:"zone"`
	}
	_ = json.Unmarshal(scope, &sc)
	allowed := map[string]bool{}
	for _, k := range perms {
		allowed[k] = true
	}
	var grants []Grant
	for _, g := range p.Grants {
		if sc.Zone != "" {
			if g.ScopeType == "all" {
				g.ScopeType, g.ScopeValue = "zone", sc.Zone
			} else if g.ScopeValue != sc.Zone {
				continue
			}
		}
		keep := map[string]bool{}
		for k := range g.Permissions {
			if allowed[k] && !NotGrantable[k] {
				keep[k] = true
			}
		}
		if len(keep) > 0 {
			g.Permissions, g.RequiresTOTP = keep, false
			grants = append(grants, g)
		}
	}
	p.Grants = grants
	if lastUsed == nil || now.Sub(*lastUsed) > time.Minute { // write last use at most once a minute
		_, _ = s.pool.Exec(ctx, `UPDATE api_tokens SET last_used_at=$2, last_used_ip=$3 WHERE id=$1`, id, now, clientIP(r))
	}
	return p, nil
}

func (s *Service) tokenRoutes(r chi.Router) {
	noTokens := func(h http.HandlerFunc) http.HandlerFunc {
		return Require("tokens.manage", func(w http.ResponseWriter, r *http.Request) {
			if PrincipalFrom(r.Context()).TokenID != "" {
				nhttp.WriteProblem(w, http.StatusForbidden, "token_cannot_manage_tokens", "A token cannot manage tokens", "Sign in as a person to create or revoke tokens.")
				return
			}
			h(w, r)
		})
	}
	r.Get("/tokens", noTokens(func(w http.ResponseWriter, r *http.Request) {
		list, err := s.ListTokens(r.Context(), PrincipalFrom(r.Context()), r.URL.Query().Get("user") == "all")
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, http.StatusOK, map[string]any{"items": list})
	}))
	r.Post("/tokens", noTokens(func(w http.ResponseWriter, r *http.Request) {
		var in TokenInput
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(&in); err != nil {
			nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", "Send valid JSON with only the documented fields.")
			return
		}
		t, value, err := s.CreateToken(r.Context(), PrincipalFrom(r.Context()), in)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		nhttp.WriteJSON(w, http.StatusCreated, map[string]any{"token": value, "details": t, "notice": "Copy the token now. It is not shown again."})
	}))
	r.Delete("/tokens/{id}", noTokens(func(w http.ResponseWriter, r *http.Request) {
		if err := s.RevokeToken(r.Context(), PrincipalFrom(r.Context()), chi.URLParam(r, "id")); err != nil {
			apierr.Write(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}
