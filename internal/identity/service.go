package identity

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/mail"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/platform/crypto"
)

// Errors the HTTP layer maps to problem responses.
var (
	ErrSetupCompleted      = errors.New("setup_completed")
	ErrSetupTokenInvalid   = errors.New("setup_token_invalid")
	ErrSetupPendingExpired = errors.New("setup_pending_expired")
	ErrTOTPInvalid         = errors.New("totp_invalid")
	ErrInvalidCredentials  = errors.New("invalid_credentials")
	ErrNoSession           = errors.New("unauthenticated")
	ErrSessionRevoked      = errors.New("session_revoked")
	ErrNotFound            = errors.New("not_found")
)

// FieldError names one invalid input.
type FieldError struct {
	Field string `json:"field"`
	Code  string `json:"code"`
	Msg   string `json:"message"`
}

// ValidationError carries every invalid field of a request.
type ValidationError struct{ Errors []FieldError }

func (v *ValidationError) Error() string { return "validation failed" }

// Timing rules.
const (
	setupPendingTTL = 30 * time.Minute
	challengeTTL    = 5 * time.Minute
	sessionIdle     = 30 * time.Minute
	sessionAbsolute = 12 * time.Hour
	lockThreshold   = 5
	lockWindow      = 15 * time.Minute
)

// Service holds the identity logic. It never logs or returns passwords, codes or session ids.
type Service struct {
	pool   *pgxpool.Pool
	kek    *crypto.KEK
	log    *slog.Logger
	now    func() time.Time
	audit  audit.Writer
	Issuer string
	rl     *limiter
	// OrgTimeZone returns the organisation's time zone for GET /me (nil or empty means UTC).
	OrgTimeZone func(context.Context) string
}

// New returns a service. now may be nil (real time).
func New(pool *pgxpool.Pool, kek *crypto.KEK, log *slog.Logger, now func() time.Time) *Service {
	if now == nil {
		now = time.Now
	}
	return &Service{pool: pool, kek: kek, log: log, now: now, Issuer: "Network Management", rl: newLimiter(10, 5, now)}
}

func hashToken(s string) []byte { h := sha256.Sum256([]byte(s)); return h[:] }

func randomToken(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

const base62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

func randomBase62(n int) (string, error) {
	out := make([]byte, n)
	for i := range out {
		v, err := rand.Int(rand.Reader, big.NewInt(int64(len(base62))))
		if err != nil {
			return "", err
		}
		out[i] = base62[v.Int64()]
	}
	return string(out), nil
}

func (s *Service) seal(secret, aad string) ([]byte, error) {
	e, err := crypto.Seal(s.kek, []byte(secret), []byte(aad))
	if err != nil {
		return nil, err
	}
	return e.Marshal()
}

func (s *Service) unseal(b []byte, aad string) (string, error) {
	e, err := crypto.ParseEnvelope(b)
	if err != nil {
		return "", err
	}
	pt, err := crypto.Open(s.kek, e, []byte(aad))
	return string(pt), err
}

// ---------- first-run setup ----------

// SetupRequired is true while no user exists.
func (s *Service) SetupRequired(ctx context.Context) (bool, error) {
	var n int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM users`).Scan(&n); err != nil {
		return false, err
	}
	return n == 0, nil
}

// RotateSetupToken creates a new setup token and invalidates the previous one. It returns ErrSetupCompleted once a user exists.
// Only the SHA-256 of the token is stored.
func (s *Service) RotateSetupToken(ctx context.Context) (string, error) {
	req, err := s.SetupRequired(ctx)
	if err != nil {
		return "", err
	}
	if !req {
		return "", ErrSetupCompleted
	}
	tok, err := randomBase62(43)
	if err != nil {
		return "", err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE setup_tokens SET invalidated_at = now() WHERE invalidated_at IS NULL`); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO setup_tokens (token_hash) VALUES ($1)`, hashToken(tok)); err != nil {
		return "", err
	}
	return tok, tx.Commit(ctx)
}

// SetupBegin checks the request, stores it for 30 minutes and returns the TOTP secret to show as a QR code. It creates no user.
type SetupBegin struct {
	SetupToken, OrgName, DisplayName, Email, Password string
}

// SetupBeginResult is returned to the browser.
type SetupBeginResult struct {
	SetupID    string    `json:"setup_id"`
	TOTPSecret string    `json:"totp_secret"`
	OTPAuthURI string    `json:"otpauth_uri"`
	ExpiresAt  time.Time `json:"expires_at"`
}

func validEmail(e string) bool {
	a, err := mail.ParseAddress(e)
	return err == nil && a.Address == e && strings.Contains(e, "@") && len(e) <= 254
}

// Begin implements POST /setup/begin.
func (s *Service) Begin(ctx context.Context, in SetupBegin) (*SetupBeginResult, error) {
	req, err := s.SetupRequired(ctx)
	if err != nil {
		return nil, err
	}
	if !req {
		return nil, ErrSetupCompleted
	}
	var ok bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM setup_tokens WHERE token_hash=$1 AND invalidated_at IS NULL)`, hashToken(in.SetupToken)).Scan(&ok); err != nil {
		return nil, err
	}
	if !ok {
		return nil, ErrSetupTokenInvalid
	}
	var ve ValidationError
	if n := len([]rune(strings.TrimSpace(in.OrgName))); n == 0 || n > 100 {
		ve.Errors = append(ve.Errors, FieldError{"org_name", "field_invalid", "Enter an organisation name of up to 100 characters."})
	}
	if n := len([]rune(strings.TrimSpace(in.DisplayName))); n == 0 || n > 100 {
		ve.Errors = append(ve.Errors, FieldError{"owner_display_name", "field_invalid", "Enter your name, up to 100 characters."})
	}
	if !validEmail(in.Email) {
		ve.Errors = append(ve.Errors, FieldError{"email", "email_invalid", "Enter a valid email address."})
	}
	if err := CheckPassword(in.Password); err != nil {
		ve.Errors = append(ve.Errors, FieldError{"password", "password_weak", strings.TrimPrefix(err.Error(), "password_weak: ")})
	}
	if len(ve.Errors) > 0 {
		return nil, &ve
	}
	secret, err := NewTOTPSecret()
	if err != nil {
		return nil, err
	}
	id := uuid.New()
	sealed, err := s.seal(secret, id.String())
	if err != nil {
		return nil, err
	}
	pw, err := HashPassword(in.Password)
	if err != nil {
		return nil, err
	}
	exp := s.now().Add(setupPendingTTL)
	if _, err := s.pool.Exec(ctx, `INSERT INTO setup_pending (id, org_name, owner_display_name, email, password_hash, totp_secret, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
		id, strings.TrimSpace(in.OrgName), strings.TrimSpace(in.DisplayName), in.Email, pw, sealed, exp); err != nil {
		return nil, err
	}
	return &SetupBeginResult{SetupID: id.String(), TOTPSecret: secret, OTPAuthURI: OTPAuthURI(s.Issuer, in.Email, secret), ExpiresAt: exp}, nil
}

// User is what the API shows about a person.
type User struct {
	ID          string     `json:"id"`
	Email       string     `json:"email"`
	DisplayName string     `json:"display_name"`
	State       string     `json:"state"`
	TOTPEnabled bool       `json:"totp_enabled"`
	Role        string     `json:"role"`
	Scope       string     `json:"scope"`
	LastSignIn  *time.Time `json:"last_sign_in_at"`
}

// SetupCompleteResult is what POST /setup/complete returns.
type SetupCompleteResult struct {
	RecoveryCodes []string
	User          User
	Session       SessionTokens
}

// Complete implements POST /setup/complete: org, Owner, role, recovery codes and audit events in one transaction.
func (s *Service) Complete(ctx context.Context, setupID, code, ip, ua string) (*SetupCompleteResult, error) {
	id, err := uuid.Parse(setupID)
	if err != nil {
		return nil, ErrSetupPendingExpired
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(7461002)`); err != nil {
		return nil, err
	}
	var users int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM users`).Scan(&users); err != nil {
		return nil, err
	}
	if users > 0 {
		return nil, ErrSetupCompleted
	}
	var org, name, email, pw string
	var sealed []byte
	var attempts int
	var exp time.Time
	if err := tx.QueryRow(ctx, `SELECT org_name, owner_display_name, email, password_hash, totp_secret, attempts, expires_at FROM setup_pending WHERE id=$1`, id).Scan(&org, &name, &email, &pw, &sealed, &attempts, &exp); err != nil {
		return nil, ErrSetupPendingExpired
	}
	if !s.now().Before(exp) {
		return nil, ErrSetupPendingExpired
	}
	secret, err := s.unseal(sealed, id.String())
	if err != nil {
		return nil, ErrSetupPendingExpired
	}
	if !VerifyTOTP(secret, code, s.now()) {
		attempts++
		// the counter must survive the rollback of this request, so it is written outside the transaction
		if attempts >= 5 {
			_, _ = s.pool.Exec(ctx, `DELETE FROM setup_pending WHERE id=$1`, id)
			return nil, ErrSetupPendingExpired
		}
		_, _ = s.pool.Exec(ctx, `UPDATE setup_pending SET attempts=$2 WHERE id=$1`, id, attempts)
		return nil, ErrTOTPInvalid
	}
	orgID, userID := uuid.New(), uuid.New()
	resealed, err := s.seal(secret, userID.String())
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO orgs (id, name) VALUES ($1,$2)`, orgID, org); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO users (id, org_id, email, display_name, password_hash, totp_secret, totp_enabled, state, last_sign_in_at) VALUES ($1,$2,$3,$4,$5,$6,true,'active',now())`,
		userID, orgID, email, name, pw, resealed); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO role_assignments (user_id, role, scope_type) VALUES ($1,'Owner','all')`, userID); err != nil {
		return nil, err
	}
	codes, err := s.newRecoveryCodes(ctx, tx, userID)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM setup_pending WHERE id=$1`, id); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE setup_tokens SET invalidated_at = now() WHERE invalidated_at IS NULL`); err != nil {
		return nil, err
	}
	sys := audit.System("setup")
	owner := audit.Actor{Type: "user", ID: userID.String(), Name: name}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: sys, Action: "org.created", TargetType: "org", TargetID: orgID.String(), TargetName: org}); err != nil {
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: owner, Action: "user.created", TargetType: "user", TargetID: userID.String(), TargetName: email, Detail: map[string]any{"role": "Owner", "via": "setup"}}); err != nil {
		return nil, err
	}
	sess, err := s.newSession(ctx, tx, userID, ip, ua)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	u := User{ID: userID.String(), Email: email, DisplayName: name, State: "active", TOTPEnabled: true, Role: "Owner", Scope: "all"}
	return &SetupCompleteResult{RecoveryCodes: codes, User: u, Session: *sess}, nil
}

// newRecoveryCodes replaces the user's codes with 10 fresh ones and returns them once. Only argon2id hashes are stored.
func (s *Service) newRecoveryCodes(ctx context.Context, tx pgx.Tx, userID uuid.UUID) ([]string, error) {
	if _, err := tx.Exec(ctx, `DELETE FROM recovery_codes WHERE user_id=$1`, userID); err != nil {
		return nil, err
	}
	const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
	codes := make([]string, 0, 10)
	for i := 0; i < 10; i++ {
		raw := make([]byte, 10)
		for j := range raw {
			v, err := rand.Int(rand.Reader, big.NewInt(int64(len(alphabet))))
			if err != nil {
				return nil, err
			}
			raw[j] = alphabet[v.Int64()]
		}
		code := string(raw[:5]) + "-" + string(raw[5:])
		h, err := HashPassword(code)
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO recovery_codes (user_id, code_hash) VALUES ($1,$2)`, userID, h); err != nil {
			return nil, err
		}
		codes = append(codes, code)
	}
	return codes, nil
}

// ---------- sessions ----------

// SessionTokens are the two cookie values of a new session. They exist only in memory and in the response.
type SessionTokens struct {
	ID, CSRF string
	Expires  time.Time
}

func (s *Service) newSession(ctx context.Context, q interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}, userID uuid.UUID, ip, ua string) (*SessionTokens, error) {
	id, err := randomToken(32)
	if err != nil {
		return nil, err
	}
	csrf, err := randomToken(24)
	if err != nil {
		return nil, err
	}
	exp := s.now().Add(sessionAbsolute)
	if len(ua) > 300 {
		ua = ua[:300]
	}
	_, err = q.Exec(ctx, `INSERT INTO sessions (id_hash, user_id, expires_at, ip, user_agent, csrf_hash, created_at, last_seen_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
		hashToken(id), userID, exp, ip, ua, hashToken(csrf), s.now())
	return &SessionTokens{ID: id, CSRF: csrf, Expires: exp}, err
}

// Logout revokes the session with the given id.
func (s *Service) Logout(ctx context.Context, p *Principal) error {
	_, err := s.pool.Exec(ctx, `UPDATE sessions SET revoked_at = now() WHERE id_hash=$1 AND revoked_at IS NULL`, p.sessionHash)
	if err == nil {
		_ = s.audit.Record(ctx, s.pool, audit.Event{Actor: p.Actor(), Action: "auth.logout", TargetType: "user", TargetID: p.UserID, TargetName: p.Email})
	}
	return err
}

// SessionInfo describes one of the caller's sessions.
type SessionInfo struct {
	ID        string    `json:"id"`
	CreatedAt time.Time `json:"created_at"`
	LastSeen  time.Time `json:"last_seen_at"`
	IP        string    `json:"ip"`
	UserAgent string    `json:"user_agent"`
	Current   bool      `json:"current"`
}

// Sessions lists the caller's active sessions. The id is the first 16 hex digits of the stored hash, never the cookie value.
func (s *Service) Sessions(ctx context.Context, p *Principal) ([]SessionInfo, error) {
	rows, err := s.pool.Query(ctx, `SELECT id_hash, created_at, last_seen_at, ip, user_agent FROM sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at > $2 ORDER BY created_at DESC`, p.UserID, s.now())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []SessionInfo
	for rows.Next() {
		var h []byte
		var si SessionInfo
		if err := rows.Scan(&h, &si.CreatedAt, &si.LastSeen, &si.IP, &si.UserAgent); err != nil {
			return nil, err
		}
		si.ID = fmt.Sprintf("%x", h[:8])
		si.Current = string(h) == string(p.sessionHash)
		out = append(out, si)
	}
	return out, rows.Err()
}

// RevokeSession ends one of the caller's own sessions. Another user's session id is "not found".
func (s *Service) RevokeSession(ctx context.Context, p *Principal, shortID string) error {
	tag, err := s.pool.Exec(ctx, `UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL AND encode(substring(id_hash from 1 for 8),'hex')=$2`, p.UserID, shortID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// ---------- rate limit ----------

type limiter struct {
	mu      sync.Mutex
	rate    float64 // tokens per second
	burst   float64
	now     func() time.Time
	buckets map[string]*bucket
}

type bucket struct {
	tokens float64
	last   time.Time
}

func newLimiter(perMinute, burst int, now func() time.Time) *limiter {
	return &limiter{rate: float64(perMinute) / 60, burst: float64(burst), now: now, buckets: map[string]*bucket{}}
}

// Allow takes one token for key. When none is left it returns false and how long to wait.
func (l *limiter) Allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	t := l.now()
	b, ok := l.buckets[key]
	if !ok {
		b = &bucket{tokens: l.burst, last: t}
		l.buckets[key] = b
	}
	b.tokens = minF(l.burst, b.tokens+t.Sub(b.last).Seconds()*l.rate)
	b.last = t
	if b.tokens >= 1 {
		b.tokens--
		return true, 0
	}
	return false, time.Duration((1 - b.tokens) / l.rate * float64(time.Second))
}

func minF(a, b float64) float64 {
	if a < b {
		return a
	}
	return b
}
