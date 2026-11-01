package identity

import (
	"context"
	"crypto/subtle"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/jooservices/network-management/internal/audit"
)

// ListUsers returns everyone in the organisation.
func (s *Service) ListUsers(ctx context.Context) ([]User, error) {
	rows, err := s.pool.Query(ctx, `SELECT u.id, u.email, u.display_name, u.state, u.totp_enabled, u.last_sign_in_at, COALESCE(a.role,''), COALESCE(a.scope_type,''), COALESCE(a.scope_value,'')
		FROM users u LEFT JOIN LATERAL (SELECT role, scope_type, scope_value FROM role_assignments WHERE user_id=u.id ORDER BY id LIMIT 1) a ON true ORDER BY lower(u.display_name)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []User{}
	for rows.Next() {
		var u User
		var id uuid.UUID
		var st, sv string
		if err := rows.Scan(&id, &u.Email, &u.DisplayName, &u.State, &u.TOTPEnabled, &u.LastSignIn, &u.Role, &st, &sv); err != nil {
			return nil, err
		}
		u.ID = id.String()
		u.Scope = "all"
		if st == "zone" {
			u.Scope = "zone:" + sv
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// Invite is a new person to add.
type Invite struct{ Email, DisplayName, Role, ScopeType, ScopeValue string }

func parseScope(scope string) (string, string, bool) {
	if scope == "" || scope == "all" {
		return "all", "", true
	}
	if v, ok := strings.CutPrefix(scope, "zone:"); ok && v != "" {
		return "zone", v, true
	}
	return "", "", false
}

// ParseScope turns "all" or "zone:<name>" into the stored form.
func ParseScope(scope string) (string, string, bool) { return parseScope(scope) }

// InviteUser creates an invited user and returns a one-time invitation token (valid 7 days). Only its hash is stored.
func (s *Service) InviteUser(ctx context.Context, by *Principal, in Invite) (User, string, error) {
	var ve ValidationError
	if !validEmail(in.Email) {
		ve.Errors = append(ve.Errors, FieldError{"email", "email_invalid", "Enter a valid email address."})
	}
	if n := len([]rune(strings.TrimSpace(in.DisplayName))); n == 0 || n > 100 {
		ve.Errors = append(ve.Errors, FieldError{"display_name", "field_invalid", "Enter a name of up to 100 characters."})
	}
	if in.ScopeType == "" {
		in.ScopeType = "all"
	}
	var roleOK bool
	_ = s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM roles WHERE name=$1)`, in.Role).Scan(&roleOK)
	if !roleOK {
		ve.Errors = append(ve.Errors, FieldError{"role", "role_unknown", "Choose Owner, Operator or Viewer."})
	}
	if len(ve.Errors) > 0 {
		return User{}, "", &ve
	}
	var org uuid.UUID
	if err := s.pool.QueryRow(ctx, `SELECT id FROM orgs LIMIT 1`).Scan(&org); err != nil {
		return User{}, "", err
	}
	tok, err := randomBase62(40)
	if err != nil {
		return User{}, "", err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return User{}, "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	id := uuid.New()
	if _, err := tx.Exec(ctx, `INSERT INTO users (id, org_id, email, display_name, state, invite_hash, invite_expires_at) VALUES ($1,$2,$3,$4,'invited',$5,$6)`,
		id, org, in.Email, strings.TrimSpace(in.DisplayName), hashToken(tok), s.now().Add(7*24*time.Hour)); err != nil {
		if strings.Contains(err.Error(), "users_email_idx") {
			return User{}, "", &ValidationError{Errors: []FieldError{{"email", "email_taken", "A user with this email already exists."}}}
		}
		return User{}, "", err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO role_assignments (user_id, role, scope_type, scope_value) VALUES ($1,$2,$3,$4)`, id, in.Role, in.ScopeType, in.ScopeValue); err != nil {
		return User{}, "", err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: by.Actor(), Action: "user.invited", TargetType: "user", TargetID: id.String(), TargetName: in.Email, Detail: map[string]any{"role": in.Role, "scope": in.ScopeType + ":" + in.ScopeValue}}); err != nil {
		return User{}, "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return User{}, "", err
	}
	scope := "all"
	if in.ScopeType == "zone" {
		scope = "zone:" + in.ScopeValue
	}
	return User{ID: id.String(), Email: in.Email, DisplayName: in.DisplayName, State: "invited", Role: in.Role, Scope: scope}, tok, nil
}

// AcceptInvite sets the password of an invited user and activates the account.
func (s *Service) AcceptInvite(ctx context.Context, token, password string) error {
	if err := CheckPassword(password); err != nil {
		return &ValidationError{Errors: []FieldError{{"password", "password_weak", strings.TrimPrefix(err.Error(), "password_weak: ")}}}
	}
	h, err := HashPassword(password)
	if err != nil {
		return err
	}
	var id uuid.UUID
	var name, email string
	err = s.pool.QueryRow(ctx, `UPDATE users SET password_hash=$2, state='active', invite_hash=NULL, invite_expires_at=NULL WHERE invite_hash=$1 AND invite_expires_at > $3 AND state='invited' RETURNING id, display_name, email`,
		hashToken(token), h, s.now()).Scan(&id, &name, &email)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	return s.audit.Record(ctx, s.pool, audit.Event{Actor: audit.Actor{Type: "user", ID: id.String(), Name: name}, Action: "user.invite.accepted", TargetType: "user", TargetID: id.String(), TargetName: email})
}

// UpdateUser changes the role, scope or state of a user. The last active Owner cannot be demoted or disabled.
func (s *Service) UpdateUser(ctx context.Context, by *Principal, id, role, scope, state string) error {
	uid, err := uuid.Parse(id)
	if err != nil {
		return ErrNotFound
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(7461003)`); err != nil {
		return err
	}
	var email, curRole, curState string
	if err := tx.QueryRow(ctx, `SELECT u.email, u.state, COALESCE((SELECT role FROM role_assignments WHERE user_id=u.id ORDER BY id LIMIT 1),'') FROM users u WHERE u.id=$1`, uid).Scan(&email, &curState, &curRole); err != nil {
		return ErrNotFound
	}
	newRole, newState := curRole, curState
	if role != "" {
		newRole = role
	}
	if state != "" {
		if state != "active" && state != "disabled" {
			return &ValidationError{Errors: []FieldError{{"state", "field_invalid", "State must be active or disabled."}}}
		}
		newState = state
		if state == "active" && curState == "disabled" {
			// someone who never accepted the invitation has no password yet: they go back to waiting for it
			var hasPassword bool
			if err := tx.QueryRow(ctx, `SELECT password_hash IS NOT NULL AND password_hash <> '' FROM users WHERE id=$1`, uid).Scan(&hasPassword); err == nil && !hasPassword {
				newState = "invited"
			}
		}
	}
	if curRole == "Owner" && curState == "active" && (newRole != "Owner" || newState != "active") {
		var owners int
		_ = tx.QueryRow(ctx, `SELECT count(*) FROM users u JOIN role_assignments a ON a.user_id=u.id WHERE a.role='Owner' AND u.state='active'`).Scan(&owners)
		if owners <= 1 {
			return &ValidationError{Errors: []FieldError{{"role", "last_owner", "The last Owner cannot be demoted or disabled."}}}
		}
	}
	if role != "" || scope != "" {
		st, sv, ok := parseScope(scope)
		if !ok {
			return &ValidationError{Errors: []FieldError{{"scope", "field_invalid", "Scope must be all or zone:<name>."}}}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM role_assignments WHERE user_id=$1`, uid); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO role_assignments (user_id, role, scope_type, scope_value) VALUES ($1,$2,$3,$4)`, uid, newRole, st, sv); err != nil {
			return &ValidationError{Errors: []FieldError{{"role", "role_unknown", "Choose Owner, Operator or Viewer."}}}
		}
	}
	if newState != curState {
		if _, err := tx.Exec(ctx, `UPDATE users SET state=$2 WHERE id=$1`, uid, newState); err != nil {
			return err
		}
	}
	// a change of role, scope or state ends the person's sessions (no stale permissions, no fixation)
	if _, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL`, uid); err != nil {
		return err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: by.Actor(), Action: "user.updated", TargetType: "user", TargetID: id, TargetName: email, Detail: map[string]any{"role": newRole, "state": newState, "scope": scope}}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ResetTOTP removes a person's authenticator so they enrol again at the next sign-in.
func (s *Service) ResetTOTP(ctx context.Context, by *Principal, id string) error {
	uid, err := uuid.Parse(id)
	if err != nil {
		return ErrNotFound
	}
	var email string
	if err := s.pool.QueryRow(ctx, `UPDATE users SET totp_enabled=false, totp_secret=NULL WHERE id=$1 RETURNING email`, uid).Scan(&email); err != nil {
		return ErrNotFound
	}
	_, _ = s.pool.Exec(ctx, `UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL`, uid)
	return s.audit.Record(ctx, s.pool, audit.Event{Actor: by.Actor(), Action: "user.totp.reset", TargetType: "user", TargetID: id, TargetName: email})
}

// BeginTOTP starts enrolment for the signed-in person and returns the secret to show as a QR code.
func (s *Service) BeginTOTP(ctx context.Context, p *Principal) (secret, uri string, err error) {
	secret, err = NewTOTPSecret()
	if err != nil {
		return "", "", err
	}
	sealed, err := s.seal(secret, p.UserID)
	if err != nil {
		return "", "", err
	}
	if _, err := s.pool.Exec(ctx, `UPDATE users SET totp_secret=$2 WHERE id=$1 AND totp_enabled=false`, p.UserID, sealed); err != nil {
		return "", "", err
	}
	return secret, OTPAuthURI(s.Issuer, p.Email, secret), nil
}

// EnableTOTP finishes enrolment: it checks a code and returns ten recovery codes, shown once.
func (s *Service) EnableTOTP(ctx context.Context, p *Principal, code string) ([]string, error) {
	var sealed []byte
	if err := s.pool.QueryRow(ctx, `SELECT totp_secret FROM users WHERE id=$1 AND totp_enabled=false`, p.UserID).Scan(&sealed); err != nil || sealed == nil {
		return nil, ErrTOTPInvalid
	}
	secret, err := s.unseal(sealed, p.UserID)
	if err != nil || !VerifyTOTP(secret, code, s.now()) {
		return nil, ErrTOTPInvalid
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	uid, _ := uuid.Parse(p.UserID)
	if _, err := tx.Exec(ctx, `UPDATE users SET totp_enabled=true WHERE id=$1`, uid); err != nil {
		return nil, err
	}
	codes, err := s.newRecoveryCodes(ctx, tx, uid)
	if err != nil {
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "auth.totp.enabled", TargetType: "user", TargetID: p.UserID, TargetName: p.Email}); err != nil {
		return nil, err
	}
	return codes, tx.Commit(ctx)
}

// RegenerateRecoveryCodes replaces the person's recovery codes with 10 new ones after a fresh authenticator code. The old codes stop working.
func (s *Service) RegenerateRecoveryCodes(ctx context.Context, p *Principal, code string) ([]string, error) {
	if err := s.StepUp(ctx, p, code); err != nil {
		return nil, err
	}
	uid, err := uuid.Parse(p.UserID)
	if err != nil {
		return nil, ErrNotFound
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	codes, err := s.newRecoveryCodes(ctx, tx, uid)
	if err != nil {
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "auth.recovery_codes.regenerated", TargetType: "user", TargetID: p.UserID, TargetName: p.Email}); err != nil {
		return nil, err
	}
	return codes, tx.Commit(ctx)
}

// ChangePassword sets a new password after checking the current one, and ends the person's other sessions.
func (s *Service) ChangePassword(ctx context.Context, p *Principal, current, next string) error {
	var hash string
	if err := s.pool.QueryRow(ctx, `SELECT password_hash FROM users WHERE id=$1`, p.UserID).Scan(&hash); err != nil {
		return err
	}
	if !VerifyPassword(current, hash) {
		return &ValidationError{Errors: []FieldError{{"current_password", "password_incorrect", "The current password is not correct."}}}
	}
	if err := CheckPassword(next); err != nil {
		return &ValidationError{Errors: []FieldError{{"new_password", "password_weak", strings.TrimPrefix(err.Error(), "password_weak: ")}}}
	}
	h, err := HashPassword(next)
	if err != nil {
		return err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE users SET password_hash=$2 WHERE id=$1`, p.UserID, h); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND id_hash <> $2 AND revoked_at IS NULL`, p.UserID, p.sessionHash); err != nil {
		return err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "auth.password.changed", TargetType: "user", TargetID: p.UserID, TargetName: p.Email}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// StepUp checks a fresh authenticator code for a sensitive action (reveal a secret, unlock the vault). A code works once: the
// step it belongs to is remembered, so a code that was just used cannot be used again inside its 30-second window.
func (s *Service) StepUp(ctx context.Context, p *Principal, code string) error {
	var sealed []byte
	var last int64
	if err := s.pool.QueryRow(ctx, `SELECT totp_secret, totp_last_step FROM users WHERE id=$1 AND totp_enabled`, p.UserID).Scan(&sealed, &last); err != nil || sealed == nil {
		return ErrTOTPInvalid
	}
	secret, err := s.unseal(sealed, p.UserID)
	if err != nil {
		return ErrTOTPInvalid
	}
	now := s.now()
	code = strings.TrimSpace(code)
	for _, d := range []time.Duration{-30 * time.Second, 0, 30 * time.Second} {
		t := now.Add(d)
		step := t.Unix() / 30
		want, err := TOTPCode(secret, t)
		if err != nil || len(code) != 6 || subtleNE(want, code) {
			continue
		}
		if step <= last {
			return ErrTOTPInvalid // already used
		}
		tag, err := s.pool.Exec(ctx, `UPDATE users SET totp_last_step=$2 WHERE id=$1 AND totp_last_step < $2`, p.UserID, step)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrTOTPInvalid
		}
		return nil
	}
	return ErrTOTPInvalid
}

func subtleNE(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) != 1 }

// UnlockVault opens the vault for this session for 15 minutes after a fresh authenticator code.
func (s *Service) UnlockVault(ctx context.Context, p *Principal, code string) (time.Time, error) {
	if err := s.StepUp(ctx, p, code); err != nil {
		_ = s.audit.Record(ctx, s.pool, audit.Event{Actor: p.Actor(), Action: "vault.unlock.failed", TargetType: "vault", TargetName: "vault"})
		return time.Time{}, err
	}
	until := s.now().Add(15 * time.Minute)
	if _, err := s.pool.Exec(ctx, `UPDATE sessions SET vault_unlocked_until=$2 WHERE id_hash=$1`, p.sessionHash, until); err != nil {
		return time.Time{}, err
	}
	_ = s.audit.Record(ctx, s.pool, audit.Event{Actor: p.Actor(), Action: "vault.unlocked", TargetType: "vault", TargetName: "vault"})
	return until, nil
}

// LockVault closes the vault for this session.
func (s *Service) LockVault(ctx context.Context, p *Principal) error {
	_, err := s.pool.Exec(ctx, `UPDATE sessions SET vault_unlocked_until=NULL WHERE id_hash=$1`, p.sessionHash)
	return err
}

// VaultUnlockedUntil returns when the vault closes again for this session (zero when it is locked).
func (s *Service) VaultUnlockedUntil(ctx context.Context, p *Principal) time.Time {
	var t *time.Time
	if err := s.pool.QueryRow(ctx, `SELECT vault_unlocked_until FROM sessions WHERE id_hash=$1`, p.sessionHash).Scan(&t); err != nil || t == nil || !s.now().Before(*t) {
		return time.Time{}
	}
	return *t
}
