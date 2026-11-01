package identity

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/jooservices/network-management/internal/audit"
)

// RateLimitedError says how long to wait.
type RateLimitedError struct{ RetryAfter time.Duration }

func (e *RateLimitedError) Error() string { return "rate_limited" }

// LoginResult is the outcome of the password step.
type LoginResult struct {
	TOTPRequired bool
	Challenge    string
	Session      *SessionTokens
}

type account struct {
	id          uuid.UUID
	hash        string
	state       string
	totpEnabled bool
	secret      []byte
	failed      int
	firstFailed *time.Time
	lockedUntil *time.Time
	name, email string
}

func (s *Service) account(ctx context.Context, email string) (*account, error) {
	var a account
	err := s.pool.QueryRow(ctx, `SELECT id, password_hash, state, totp_enabled, totp_secret, failed_attempts, first_failed_at, locked_until, display_name, email FROM users WHERE lower(email)=lower($1)`, email).
		Scan(&a.id, &a.hash, &a.state, &a.totpEnabled, &a.secret, &a.failed, &a.firstFailed, &a.lockedUntil, &a.name, &a.email)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &a, err
}

func (s *Service) throttle(ip string) error {
	if ok, wait := s.rl.Allow(ip); !ok {
		return &RateLimitedError{RetryAfter: wait + time.Second}
	}
	return nil
}

// fail records one failed attempt, locks the account at the threshold, and always answers the same way.
func (s *Service) fail(ctx context.Context, a *account, reason, ip string) error {
	actor := audit.System("auth")
	var id, target string
	if a != nil {
		actor = audit.Actor{Type: "user", ID: a.id.String(), Name: a.name}
		id, target = a.id.String(), a.email
		now := s.now()
		failed := a.failed + 1
		first := a.firstFailed
		if first == nil || now.Sub(*first) > lockWindow {
			failed, first = 1, &now
		}
		var locked *time.Time
		if failed >= lockThreshold {
			t := now.Add(lockWindow)
			locked = &t
		}
		_, _ = s.pool.Exec(ctx, `UPDATE users SET failed_attempts=$2, first_failed_at=$3, locked_until=$4 WHERE id=$1`, a.id, failed, first, locked)
		if locked != nil && failed == lockThreshold {
			_ = s.audit.Record(ctx, s.pool, audit.Event{Actor: actor, Action: "auth.account.locked", TargetType: "user", TargetID: id, TargetName: target, Detail: map[string]any{"ip": ip}})
		}
	}
	_ = s.audit.Record(ctx, s.pool, audit.Event{Actor: actor, Action: "auth.login.failed", TargetType: "user", TargetID: id, TargetName: target, Detail: map[string]any{"reason": reason, "ip": ip}})
	return ErrInvalidCredentials
}

func (s *Service) success(ctx context.Context, a *account, how, ip, ua string) (*SessionTokens, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE users SET failed_attempts=0, first_failed_at=NULL, locked_until=NULL, last_sign_in_at=now() WHERE id=$1`, a.id); err != nil {
		return nil, err
	}
	sess, err := s.newSession(ctx, tx, a.id, ip, ua)
	if err != nil {
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: audit.Actor{Type: "user", ID: a.id.String(), Name: a.name}, Action: "auth.login.succeeded", TargetType: "user", TargetID: a.id.String(), TargetName: a.email, Detail: map[string]any{"via": how, "ip": ip}}); err != nil {
		return nil, err
	}
	return sess, tx.Commit(ctx)
}

// Login checks email and password. With TOTP enabled it returns a challenge for the second step; without, it signs in.
func (s *Service) Login(ctx context.Context, email, password, ip, ua string) (*LoginResult, error) {
	if err := s.throttle(ip); err != nil {
		return nil, err
	}
	a, err := s.account(ctx, email)
	if err != nil {
		return nil, err
	}
	if a == nil { // same work as a real check, so timing does not reveal whether the email exists
		VerifyPassword(password, dummyHash)
		return nil, s.fail(ctx, nil, "unknown_user", ip)
	}
	pwOK := VerifyPassword(password, a.hash)
	switch {
	case a.state != "active":
		return nil, s.fail(ctx, a, "disabled", ip)
	case a.lockedUntil != nil && s.now().Before(*a.lockedUntil):
		return nil, s.fail(ctx, a, "locked", ip)
	case !pwOK:
		return nil, s.fail(ctx, a, "bad_password", ip)
	}
	if a.totpEnabled {
		ch, err := randomToken(32)
		if err != nil {
			return nil, err
		}
		if _, err := s.pool.Exec(ctx, `INSERT INTO login_challenges (hash, user_id, expires_at) VALUES ($1,$2,$3)`, hashToken(ch), a.id, s.now().Add(challengeTTL)); err != nil {
			return nil, err
		}
		return &LoginResult{TOTPRequired: true, Challenge: ch}, nil
	}
	sess, err := s.success(ctx, a, "password", ip, ua)
	return &LoginResult{Session: sess}, err
}

// LoginTOTP finishes sign-in with an authenticator code or a recovery code.
func (s *Service) LoginTOTP(ctx context.Context, challenge, totpCode, recoveryCode, ip, ua string) (*SessionTokens, error) {
	if err := s.throttle(ip); err != nil {
		return nil, err
	}
	var uid uuid.UUID
	var exp time.Time
	if err := s.pool.QueryRow(ctx, `SELECT user_id, expires_at FROM login_challenges WHERE hash=$1`, hashToken(challenge)).Scan(&uid, &exp); err != nil || !s.now().Before(exp) {
		VerifyPassword("x", dummyHash)
		return nil, s.fail(ctx, nil, "bad_code", ip)
	}
	var email string
	_ = s.pool.QueryRow(ctx, `SELECT email FROM users WHERE id=$1`, uid).Scan(&email)
	a, err := s.account(ctx, email)
	if err != nil || a == nil {
		return nil, s.fail(ctx, nil, "bad_code", ip)
	}
	if a.state != "active" {
		return nil, s.fail(ctx, a, "disabled", ip)
	}
	if a.lockedUntil != nil && s.now().Before(*a.lockedUntil) {
		return nil, s.fail(ctx, a, "locked", ip)
	}
	ok := false
	via := "totp"
	if totpCode != "" {
		secret, err := s.unseal(a.secret, a.id.String())
		ok = err == nil && VerifyTOTP(secret, totpCode, s.now())
	} else if recoveryCode != "" {
		ok, err = s.useRecoveryCode(ctx, a.id, strings.ToLower(strings.TrimSpace(recoveryCode)))
		via = "recovery_code"
		if err != nil {
			return nil, err
		}
	}
	if !ok {
		return nil, s.fail(ctx, a, "bad_code", ip)
	}
	_, _ = s.pool.Exec(ctx, `DELETE FROM login_challenges WHERE hash=$1`, hashToken(challenge))
	return s.success(ctx, a, via, ip, ua)
}

func (s *Service) useRecoveryCode(ctx context.Context, uid uuid.UUID, code string) (bool, error) {
	rows, err := s.pool.Query(ctx, `SELECT id, code_hash FROM recovery_codes WHERE user_id=$1 AND used_at IS NULL`, uid)
	if err != nil {
		return false, err
	}
	type rc struct {
		id   int64
		hash string
	}
	var list []rc
	for rows.Next() {
		var r rc
		if err := rows.Scan(&r.id, &r.hash); err != nil {
			rows.Close()
			return false, err
		}
		list = append(list, r)
	}
	rows.Close()
	for _, r := range list {
		if VerifyPassword(code, r.hash) {
			tag, err := s.pool.Exec(ctx, `UPDATE recovery_codes SET used_at=now() WHERE id=$1 AND used_at IS NULL`, r.id)
			return err == nil && tag.RowsAffected() == 1, err
		}
	}
	return false, nil
}

// ---------- principal and permissions ----------

// Grant is one role given to a person, with its scope.
type Grant struct {
	Role         string
	ScopeType    string // all or zone
	ScopeValue   string
	Permissions  map[string]bool
	RequiresTOTP bool
}

// Principal is the signed-in person for the length of a request.
type Principal struct {
	UserID      string
	Email       string
	Name        string
	State       string
	TOTPEnabled bool
	Grants      []Grant
	sessionHash []byte
	csrfHash    []byte
	// TokenID is set when the request was made with an API token instead of a session.
	TokenID string
}

// Actor is how the principal appears in the audit log.
func (p *Principal) Actor() audit.Actor { return audit.Actor{Type: "user", ID: p.UserID, Name: p.Name} }

// Can reports whether the person holds the permission for the whole network (scope all).
func (p *Principal) Can(perm string) bool {
	for _, g := range p.Grants {
		if g.ScopeType == "all" && g.Permissions[perm] {
			return true
		}
	}
	return false
}

// CanIn reports whether the person holds the permission for the given zone (a zone-scoped role counts for its own zone).
func (p *Principal) CanIn(perm, zone string) bool {
	for _, g := range p.Grants {
		if g.Permissions[perm] && (g.ScopeType == "all" || g.ScopeValue == zone) {
			return true
		}
	}
	return false
}

// Permissions returns every permission the person holds at least in one scope, sorted.
func (p *Principal) Permissions() []string {
	seen := map[string]bool{}
	for _, g := range p.Grants {
		for k := range g.Permissions {
			seen[k] = true
		}
	}
	out := make([]string, 0, len(seen))
	for k := range seen {
		out = append(out, k)
	}
	sortStrings(out)
	return out
}

// EnrolmentRequired is true when a role needs TOTP and the person has not set it up yet.
func (p *Principal) EnrolmentRequired() bool {
	if p.TOTPEnabled {
		return false
	}
	for _, g := range p.Grants {
		if g.RequiresTOTP {
			return true
		}
	}
	return false
}

// RoleAndScope summarises the first grant for display ("Owner", "all").
func (p *Principal) RoleAndScope() (string, string) {
	if len(p.Grants) == 0 {
		return "", ""
	}
	g := p.Grants[0]
	if g.ScopeType == "all" {
		return g.Role, "all"
	}
	return g.Role, g.ScopeType + ":" + g.ScopeValue
}

func sortStrings(a []string) {
	for i := 1; i < len(a); i++ {
		for j := i; j > 0 && a[j] < a[j-1]; j-- {
			a[j], a[j-1] = a[j-1], a[j]
		}
	}
}

// Authenticate resolves the session cookie of a request. It also enforces idle and absolute timeouts and disabled users.
func (s *Service) Authenticate(ctx context.Context, r *http.Request) (*Principal, error) {
	c, err := r.Cookie(SessionCookie)
	if err != nil || c.Value == "" {
		return nil, ErrNoSession
	}
	h := hashToken(c.Value)
	var uid uuid.UUID
	var lastSeen, expires time.Time
	var revoked *time.Time
	var csrf []byte
	if err := s.pool.QueryRow(ctx, `SELECT user_id, last_seen_at, expires_at, revoked_at, csrf_hash FROM sessions WHERE id_hash=$1`, h).Scan(&uid, &lastSeen, &expires, &revoked, &csrf); err != nil {
		return nil, ErrNoSession
	}
	now := s.now()
	if revoked != nil || !now.Before(expires) || now.Sub(lastSeen) > sessionIdle {
		return nil, ErrSessionRevoked
	}
	p := &Principal{UserID: uid.String(), sessionHash: h, csrfHash: csrf}
	if err := s.fillPrincipal(ctx, p, uid); err != nil {
		return nil, err
	}
	if now.Sub(lastSeen) > time.Minute { // write last_seen at most once per minute
		_, _ = s.pool.Exec(ctx, `UPDATE sessions SET last_seen_at=$2 WHERE id_hash=$1`, h, now)
	}
	return p, nil
}

// fillPrincipal loads the person and the roles they hold into p.
func (s *Service) fillPrincipal(ctx context.Context, p *Principal, uid uuid.UUID) error {
	if err := s.pool.QueryRow(ctx, `SELECT email, display_name, state, totp_enabled FROM users WHERE id=$1`, uid).Scan(&p.Email, &p.Name, &p.State, &p.TOTPEnabled); err != nil {
		return ErrNoSession
	}
	if p.State == "disabled" {
		return ErrSessionRevoked
	}
	rows, err := s.pool.Query(ctx, `SELECT a.role, a.scope_type, a.scope_value, r.permissions, r.requires_totp FROM role_assignments a JOIN roles r ON r.name=a.role WHERE a.user_id=$1 ORDER BY a.id`, uid)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var g Grant
		var perms []string
		if err := rows.Scan(&g.Role, &g.ScopeType, &g.ScopeValue, &perms, &g.RequiresTOTP); err != nil {
			return err
		}
		g.Permissions = map[string]bool{}
		for _, x := range perms {
			g.Permissions[x] = true
		}
		p.Grants = append(p.Grants, g)
	}
	return rows.Err()
}

// CSRFValid checks the double-submit token against the cookie and the hash stored with the session.
func (p *Principal) CSRFValid(header, cookie string) bool {
	return header != "" && header == cookie && string(hashToken(header)) == string(p.csrfHash)
}
