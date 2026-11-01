package identity_test

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/crypto"
	"github.com/jooservices/network-management/internal/platform/db/dbtest"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

type env struct {
	t   *testing.T
	svc *identity.Service
	srv *httptest.Server
	now time.Time
	db  interface{}
}

type client struct {
	e       *env
	cookies map[string]string
}

func newEnv(t *testing.T) *env {
	t.Helper()
	pool := dbtest.Pool(t)
	kek, _ := crypto.GenerateKEK()
	e := &env{t: t, now: time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)}
	e.svc = identity.New(pool, kek, slog.New(slog.NewJSONHandler(io.Discard, nil)), func() time.Time { return e.now })
	r := nhttp.NewRouter(nhttp.Options{Log: slog.New(slog.NewJSONHandler(io.Discard, nil)), Mount: func(api chi.Router) { e.svc.Routes(api) }})
	e.srv = httptest.NewServer(r)
	t.Cleanup(e.srv.Close)
	e.db = pool
	return e
}

func (e *env) client() *client { return &client{e: e, cookies: map[string]string{}} }

type resp struct {
	Status int
	Header http.Header
	Body   map[string]any
	Raw    string
}

func (c *client) do(method, path string, body any, hdr map[string]string) resp {
	c.e.t.Helper()
	var rd io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, c.e.srv.URL+"/api/v1"+path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range c.cookies {
		req.AddCookie(&http.Cookie{Name: k, Value: v})
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		c.e.t.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	for _, ck := range res.Cookies() {
		if ck.MaxAge < 0 || ck.Value == "" {
			delete(c.cookies, ck.Name)
		} else {
			c.cookies[ck.Name] = ck.Value
		}
	}
	out := resp{Status: res.StatusCode, Header: res.Header, Raw: string(raw)}
	_ = json.Unmarshal(raw, &out.Body)
	return out
}

// write sends a state-changing request with the CSRF header the browser app would send.
func (c *client) write(method, path string, body any) resp {
	return c.do(method, path, body, map[string]string{"X-CSRF-Token": c.cookies[identity.CSRFCookie]})
}

func code(r resp) string { s, _ := r.Body["code"].(string); return s }

func (e *env) code(secret string) string {
	c, _ := identity.TOTPCode(secret, e.now)
	return c
}

// setup runs the whole first-run flow and returns the signed-in client, the TOTP secret and the recovery codes.
func (e *env) setup() (*client, string, []string) {
	e.t.Helper()
	tok, err := e.svc.RotateSetupToken(bg())
	if err != nil {
		e.t.Fatal(err)
	}
	c := e.client()
	b := c.do("POST", "/setup/begin", map[string]string{"setup_token": tok, "org_name": "JOO Lab", "owner_display_name": "Viet Vu", "email": "jooservices@gmail.com", "password": "correct-horse-battery"}, nil)
	if b.Status != 201 {
		e.t.Fatalf("begin: %d %s", b.Status, b.Raw)
	}
	secret := b.Body["totp_secret"].(string)
	done := c.do("POST", "/setup/complete", map[string]string{"setup_id": b.Body["setup_id"].(string), "totp_code": e.code(secret)}, nil)
	if done.Status != 201 {
		e.t.Fatalf("complete: %d %s", done.Status, done.Raw)
	}
	var codes []string
	for _, x := range done.Body["recovery_codes"].([]any) {
		codes = append(codes, x.(string))
	}
	return c, secret, codes
}

func TestSetupHappyPathAndGuards(t *testing.T) {
	e := newEnv(t)
	c := e.client()
	if r := c.do("GET", "/setup/status", nil, nil); r.Body["setup_required"] != true {
		t.Fatalf("status: %s", r.Raw)
	}
	tok, _ := e.svc.RotateSetupToken(bg())
	good := map[string]string{"setup_token": tok, "org_name": "JOO Lab", "owner_display_name": "Viet Vu", "email": "jooservices@gmail.com", "password": "correct-horse-battery"}
	with := func(k, v string) map[string]string {
		m := map[string]string{}
		for a, b := range good {
			m[a] = b
		}
		m[k] = v
		return m
	}
	if r := c.do("POST", "/setup/begin", with("setup_token", "wrong"), nil); r.Status != 401 || code(r) != "setup_token_invalid" {
		t.Fatalf("wrong token: %d %s", r.Status, r.Raw)
	}
	for field, bad := range map[string]string{"password": "short", "email": "not-an-email", "org_name": "", "owner_display_name": strings.Repeat("x", 101)} {
		r := c.do("POST", "/setup/begin", with(field, bad), nil)
		if r.Status != 422 || !strings.Contains(r.Raw, field) {
			t.Fatalf("%s=%q must be refused with that field named: %d %s", field, bad, r.Status, r.Raw)
		}
	}
	if r := c.do("POST", "/setup/begin", with("password", "password12345"), nil); r.Status != 422 || code(r) != "password_weak" {
		t.Fatalf("common password: %s", r.Raw)
	}
	b := c.do("POST", "/setup/begin", good, nil)
	if b.Status != 201 || b.Body["totp_secret"] == "" || !strings.HasPrefix(b.Body["otpauth_uri"].(string), "otpauth://totp/") {
		t.Fatalf("begin: %s", b.Raw)
	}
	if r := c.do("GET", "/setup/status", nil, nil); r.Body["setup_required"] != true {
		t.Fatal("begin must create no user")
	}
	id, secret := b.Body["setup_id"].(string), b.Body["totp_secret"].(string)
	if r := c.do("POST", "/setup/complete", map[string]string{"setup_id": id, "totp_code": "000000"}, nil); r.Status != 422 || code(r) != "totp_invalid" {
		t.Fatalf("wrong code: %d %s", r.Status, r.Raw)
	}
	done := c.do("POST", "/setup/complete", map[string]string{"setup_id": id, "totp_code": e.code(secret)}, nil)
	if done.Status != 201 || len(done.Body["recovery_codes"].([]any)) != 10 || c.cookies[identity.SessionCookie] == "" || c.cookies[identity.CSRFCookie] == "" {
		t.Fatalf("complete: %d %s", done.Status, done.Raw)
	}
	if !strings.Contains(done.Header.Get("Set-Cookie"), "HttpOnly") {
		t.Fatal("session cookie must be HttpOnly")
	}
	if r := c.do("POST", "/setup/begin", good, nil); r.Status != 409 || code(r) != "setup_completed" {
		t.Fatalf("second setup: %d %s", r.Status, r.Raw)
	}
	if r := c.do("GET", "/setup/status", nil, nil); r.Body["setup_required"] != false {
		t.Fatal("status after setup")
	}
	if _, err := e.svc.RotateSetupToken(bg()); err == nil {
		t.Fatal("no new setup token once a user exists")
	}
	me := c.do("GET", "/me", nil, nil)
	if me.Status != 200 || me.Body["role"] != "Owner" || me.Body["totp_enabled"] != true || me.Body["totp_enrolment_required"] != false || !strings.Contains(me.Raw, "users.write") {
		t.Fatalf("me: %s", me.Raw)
	}
	entries, _, _ := audit.List(bg(), e.db.(audit.Querier), audit.Filter{})
	seen := map[string]bool{}
	for _, en := range entries {
		seen[en.Action] = true
	}
	if !seen["org.created"] || !seen["user.created"] {
		t.Fatalf("audit events missing: %v", seen)
	}
}

func TestSetupTokenRotationAndPendingExpiry(t *testing.T) {
	e := newEnv(t)
	t1, _ := e.svc.RotateSetupToken(bg())
	t2, _ := e.svc.RotateSetupToken(bg())
	c := e.client()
	body := func(tok string) map[string]string {
		return map[string]string{"setup_token": tok, "org_name": "O", "owner_display_name": "N", "email": "a@b.co", "password": "correct-horse-battery"}
	}
	if r := c.do("POST", "/setup/begin", body(t1), nil); r.Status != 401 {
		t.Fatalf("a rotated token must stop working: %d", r.Status)
	}
	b := c.do("POST", "/setup/begin", body(t2), nil)
	if b.Status != 201 {
		t.Fatal(b.Raw)
	}
	e.now = e.now.Add(31 * time.Minute)
	r := c.do("POST", "/setup/complete", map[string]string{"setup_id": b.Body["setup_id"].(string), "totp_code": e.code(b.Body["totp_secret"].(string))}, nil)
	if r.Status != 410 || code(r) != "setup_pending_expired" {
		t.Fatalf("expired pending: %d %s", r.Status, r.Raw)
	}
	// five wrong codes delete the pending request
	e.now = e.now.Add(-31 * time.Minute)
	b = c.do("POST", "/setup/begin", body(t2), nil)
	for i := 0; i < 5; i++ {
		c.do("POST", "/setup/complete", map[string]string{"setup_id": b.Body["setup_id"].(string), "totp_code": "000000"}, nil)
	}
	r = c.do("POST", "/setup/complete", map[string]string{"setup_id": b.Body["setup_id"].(string), "totp_code": e.code(b.Body["totp_secret"].(string))}, nil)
	if r.Status != 410 {
		t.Fatalf("after 5 wrong codes the request must be gone: %d %s", r.Status, r.Raw)
	}
}

func TestLoginWithTOTPAndRecoveryCodes(t *testing.T) {
	e := newEnv(t)
	_, secret, recovery := e.setup()
	c := e.client()
	bad := c.do("POST", "/auth/login", map[string]string{"email": "jooservices@gmail.com", "password": "wrong-password-x"}, nil)
	unknown := c.do("POST", "/auth/login", map[string]string{"email": "nobody@example.com", "password": "wrong-password-x"}, nil)
	if bad.Status != 401 || bad.Raw != unknown.Raw || code(bad) != "invalid_credentials" {
		t.Fatalf("wrong password and unknown email must look identical:\n%s\n%s", bad.Raw, unknown.Raw)
	}
	step1 := c.do("POST", "/auth/login", map[string]string{"email": "JOOservices@Gmail.com", "password": "correct-horse-battery"}, nil)
	ch, _ := step1.Body["login_challenge"].(string)
	if step1.Status != 200 || step1.Body["totp_required"] != true || ch == "" || c.cookies[identity.SessionCookie] != "" {
		t.Fatalf("step 1 (email is case-insensitive, no session yet): %s", step1.Raw)
	}
	if r := c.do("POST", "/auth/login/totp", map[string]string{"login_challenge": ch, "totp_code": "000000"}, nil); r.Status != 401 {
		t.Fatalf("wrong code: %d", r.Status)
	}
	if r := c.do("POST", "/auth/login/totp", map[string]string{"login_challenge": ch, "totp_code": e.code(secret)}, nil); r.Status != 200 || c.cookies[identity.SessionCookie] == "" {
		t.Fatalf("right code: %d %s", r.Status, r.Raw)
	}
	// recovery code works exactly once
	c2 := e.client()
	e.now = e.now.Add(2 * time.Minute)
	ch2 := c2.do("POST", "/auth/login", map[string]string{"email": "jooservices@gmail.com", "password": "correct-horse-battery"}, nil).Body["login_challenge"].(string)
	if r := c2.do("POST", "/auth/login/totp", map[string]string{"login_challenge": ch2, "recovery_code": recovery[0]}, nil); r.Status != 200 {
		t.Fatalf("recovery code: %d %s", r.Status, r.Raw)
	}
	c3 := e.client()
	e.now = e.now.Add(2 * time.Minute)
	ch3 := c3.do("POST", "/auth/login", map[string]string{"email": "jooservices@gmail.com", "password": "correct-horse-battery"}, nil).Body["login_challenge"].(string)
	if r := c3.do("POST", "/auth/login/totp", map[string]string{"login_challenge": ch3, "recovery_code": recovery[0]}, nil); r.Status != 401 {
		t.Fatalf("a used recovery code must not work again: %d", r.Status)
	}
	// a challenge is valid for 5 minutes only
	e.now = e.now.Add(6 * time.Minute)
	if r := c3.do("POST", "/auth/login/totp", map[string]string{"login_challenge": ch3, "totp_code": e.code(secret)}, nil); r.Status != 401 {
		t.Fatalf("expired challenge: %d", r.Status)
	}
}

func TestLockoutAndRateLimit(t *testing.T) {
	e := newEnv(t)
	e.setup()
	c := e.client()
	login := func(pw string) resp {
		return c.do("POST", "/auth/login", map[string]string{"email": "jooservices@gmail.com", "password": pw}, nil)
	}
	for i := 0; i < 5; i++ {
		e.now = e.now.Add(30 * time.Second) // slow enough for the per-IP limit
		if r := login("wrong-password-" + string(rune('a'+i))); r.Status != 401 {
			t.Fatalf("attempt %d: %d", i, r.Status)
		}
	}
	e.now = e.now.Add(30 * time.Second)
	if r := login("correct-horse-battery"); r.Status != 401 || code(r) != "invalid_credentials" {
		t.Fatalf("a locked account must refuse even the right password, with the same answer: %d %s", r.Status, r.Raw)
	}
	e.now = e.now.Add(16 * time.Minute)
	if r := login("correct-horse-battery"); r.Status != 200 {
		t.Fatalf("after the lock expires: %d %s", r.Status, r.Raw)
	}
	// per-IP limit: burst of 5 then 429 with Retry-After
	e.now = e.now.Add(10 * time.Minute)
	var last resp
	for i := 0; i < 8; i++ {
		last = c.do("POST", "/auth/login", map[string]string{"email": "nobody@example.com", "password": "wrong-password-x"}, nil)
	}
	if last.Status != 429 || last.Header.Get("Retry-After") == "" {
		t.Fatalf("expected 429 with Retry-After: %d %v", last.Status, last.Header)
	}
}

func TestCSRFAndSameSiteProtection(t *testing.T) {
	e := newEnv(t)
	c, _, _ := e.setup()
	if r := c.do("POST", "/me/password", map[string]string{"current_password": "x", "new_password": "y"}, nil); r.Status != 403 || code(r) != "csrf_failed" {
		t.Fatalf("missing token: %d %s", r.Status, r.Raw)
	}
	if r := c.do("POST", "/me/password", map[string]string{"current_password": "x", "new_password": "y"}, map[string]string{"X-CSRF-Token": "forged"}); r.Status != 403 {
		t.Fatalf("forged token: %d", r.Status)
	}
	if r := c.do("POST", "/auth/logout", nil, map[string]string{"X-CSRF-Token": c.cookies[identity.CSRFCookie], "Sec-Fetch-Site": "cross-site"}); r.Status != 403 {
		t.Fatalf("cross-site: %d", r.Status)
	}
	if r := c.do("GET", "/me", nil, map[string]string{"Sec-Fetch-Site": "cross-site"}); r.Status != 200 {
		t.Fatalf("reads are not CSRF-relevant: %d", r.Status)
	}
	if r := c.write("POST", "/auth/logout", nil); r.Status != 204 {
		t.Fatalf("logout: %d", r.Status)
	}
	if r := c.do("GET", "/me", nil, nil); r.Status != 401 {
		t.Fatalf("after logout: %d", r.Status)
	}
}

func TestSessionTimeoutsAndRevocation(t *testing.T) {
	e := newEnv(t)
	c, _, _ := e.setup()
	e.now = e.now.Add(20 * time.Minute)
	if r := c.do("GET", "/me", nil, nil); r.Status != 200 {
		t.Fatalf("active within idle window: %d", r.Status)
	}
	e.now = e.now.Add(31 * time.Minute)
	if r := c.do("GET", "/me", nil, nil); r.Status != 401 || code(r) != "session_revoked" {
		t.Fatalf("idle timeout: %d %s", r.Status, r.Raw)
	}
	c2, _, _ := newEnv(t).setup()
	e2 := c2.e
	for i := 0; i < 25; i++ { // keep it busy so only the absolute limit can end it
		e2.now = e2.now.Add(29 * time.Minute)
		if r := c2.do("GET", "/me", nil, nil); i < 24 && r.Status != 200 && e2.now.Sub(time.Date(2026, 11, 1, 9, 0, 0, 0, time.UTC)) < 12*time.Hour {
			t.Fatalf("step %d: %d", i, r.Status)
		}
	}
	if r := c2.do("GET", "/me", nil, nil); r.Status != 401 {
		t.Fatalf("absolute timeout: %d", r.Status)
	}
}

func TestUsersRolesAndForcedEnrolment(t *testing.T) {
	e := newEnv(t)
	owner, _, _ := e.setup()
	inv := owner.write("POST", "/users", map[string]string{"email": "sam@example.test", "display_name": "Sam Okafor", "role": "Operator", "scope": "zone:Servers"})
	if inv.Status != 201 || inv.Body["invite_token"] == "" {
		t.Fatalf("invite: %d %s", inv.Status, inv.Raw)
	}
	tok := inv.Body["invite_token"].(string)
	if r := owner.write("POST", "/users", map[string]string{"email": "sam@example.test", "display_name": "Dup", "role": "Viewer"}); r.Status != 422 || !strings.Contains(r.Raw, "email_taken") {
		t.Fatalf("duplicate email: %d %s", r.Status, r.Raw)
	}
	if r := owner.write("POST", "/users", map[string]string{"email": "x@example.test", "display_name": "X", "role": "God"}); r.Status != 422 {
		t.Fatalf("unknown role: %d", r.Status)
	}
	sam := e.client()
	if r := sam.do("POST", "/auth/accept-invite", map[string]string{"invite_token": tok, "password": "short"}, nil); r.Status != 422 {
		t.Fatalf("weak invite password: %d", r.Status)
	}
	if r := sam.do("POST", "/auth/accept-invite", map[string]string{"invite_token": tok, "password": "another-long-password"}, nil); r.Status != 204 {
		t.Fatalf("accept: %d %s", r.Status, r.Raw)
	}
	if r := sam.do("POST", "/auth/accept-invite", map[string]string{"invite_token": tok, "password": "another-long-password"}, nil); r.Status != 404 {
		t.Fatalf("an invitation works once: %d", r.Status)
	}
	if r := sam.do("POST", "/auth/login", map[string]string{"email": "sam@example.test", "password": "another-long-password"}, nil); r.Status != 200 || sam.cookies[identity.SessionCookie] == "" {
		t.Fatalf("operator without TOTP gets a session: %d %s", r.Status, r.Raw)
	}
	me := sam.do("GET", "/me", nil, nil)
	if me.Body["totp_enrolment_required"] != true || me.Body["scope"] != "zone:Servers" {
		t.Fatalf("me must demand enrolment: %s", me.Raw)
	}
	if r := sam.do("GET", "/users", nil, nil); r.Status != 403 || code(r) != "totp_enrolment_required" {
		t.Fatalf("every other endpoint is blocked until enrolment: %d %s", r.Status, r.Raw)
	}
	begin := sam.write("POST", "/me/totp/begin", nil)
	if begin.Status != 200 {
		t.Fatalf("begin enrol: %d %s", begin.Status, begin.Raw)
	}
	if r := sam.write("POST", "/me/totp/enable", map[string]string{"totp_code": "000000"}); r.Status != 422 {
		t.Fatalf("wrong enrol code: %d", r.Status)
	}
	en := sam.write("POST", "/me/totp/enable", map[string]string{"totp_code": e.code(begin.Body["totp_secret"].(string))})
	if en.Status != 200 || len(en.Body["recovery_codes"].([]any)) != 10 {
		t.Fatalf("enable: %d %s", en.Status, en.Raw)
	}
	if r := sam.do("GET", "/users", nil, nil); r.Status != 403 || code(r) != "forbidden" {
		t.Fatalf("after enrolment the block is lifted, but a zone-scoped Operator still may not list every user: %d %s", r.Status, r.Raw)
	}
	if r := sam.do("GET", "/me", nil, nil); r.Status != 200 || r.Body["totp_enrolment_required"] != false {
		t.Fatalf("enrolment done: %s", r.Raw)
	}
	if r := sam.write("POST", "/users", map[string]string{"email": "z@example.test", "display_name": "Z", "role": "Viewer"}); r.Status != 403 || code(r) != "forbidden" {
		t.Fatalf("an Operator may not invite: %d %s", r.Status, r.Raw)
	}
	list := owner.do("GET", "/users", nil, nil)
	var samID string
	for _, u := range list.Body["items"].([]any) {
		if m := u.(map[string]any); m["email"] == "sam@example.test" {
			samID = m["id"].(string)
		}
	}
	if r := owner.write("PATCH", "/users/"+samID, map[string]string{"state": "disabled"}); r.Status != 204 {
		t.Fatalf("disable: %d %s", r.Status, r.Raw)
	}
	if r := sam.do("GET", "/me", nil, nil); r.Status != 401 {
		t.Fatalf("a disabled user's session must end: %d", r.Status)
	}
	var ownerID string
	for _, u := range list.Body["items"].([]any) {
		if m := u.(map[string]any); m["role"] == "Owner" {
			ownerID = m["id"].(string)
		}
	}
	if r := owner.write("PATCH", "/users/"+ownerID, map[string]string{"role": "Viewer"}); r.Status != 422 || !strings.Contains(r.Raw, "last_owner") {
		t.Fatalf("last Owner must be protected: %d %s", r.Status, r.Raw)
	}
	if r := owner.write("PATCH", "/users/"+ownerID, map[string]string{"state": "disabled"}); r.Status != 422 {
		t.Fatalf("last Owner must not be disabled: %d", r.Status)
	}
	if r := owner.write("POST", "/users/"+samID+"/reset-totp", nil); r.Status != 204 {
		t.Fatalf("reset totp: %d", r.Status)
	}
}

func TestOwnSessionsListAndRevoke(t *testing.T) {
	e := newEnv(t)
	a, secret, _ := e.setup()
	b := e.client()
	e.now = e.now.Add(time.Minute)
	ch := b.do("POST", "/auth/login", map[string]string{"email": "jooservices@gmail.com", "password": "correct-horse-battery"}, nil).Body["login_challenge"].(string)
	b.do("POST", "/auth/login/totp", map[string]string{"login_challenge": ch, "totp_code": e.code(secret)}, nil)
	list := a.do("GET", "/auth/sessions", nil, nil)
	items := list.Body["items"].([]any)
	if len(items) != 2 {
		t.Fatalf("two sessions expected: %s", list.Raw)
	}
	var other string
	for _, it := range items {
		if m := it.(map[string]any); m["current"] == false {
			other = m["id"].(string)
		}
	}
	if r := a.write("DELETE", "/auth/sessions/"+other, nil); r.Status != 204 {
		t.Fatalf("revoke: %d", r.Status)
	}
	if r := b.do("GET", "/me", nil, nil); r.Status != 401 {
		t.Fatalf("the revoked session must stop working: %d", r.Status)
	}
	if r := a.write("DELETE", "/auth/sessions/deadbeefdeadbeef", nil); r.Status != 404 {
		t.Fatalf("unknown session id: %d", r.Status)
	}
}

func TestPasswordChangeEndsOtherSessions(t *testing.T) {
	e := newEnv(t)
	a, secret, _ := e.setup()
	b := e.client()
	e.now = e.now.Add(time.Minute)
	ch := b.do("POST", "/auth/login", map[string]string{"email": "jooservices@gmail.com", "password": "correct-horse-battery"}, nil).Body["login_challenge"].(string)
	b.do("POST", "/auth/login/totp", map[string]string{"login_challenge": ch, "totp_code": e.code(secret)}, nil)
	if r := a.write("POST", "/me/password", map[string]string{"current_password": "wrong", "new_password": "a-new-long-password"}); r.Status != 422 {
		t.Fatalf("wrong current: %d", r.Status)
	}
	if r := a.write("POST", "/me/password", map[string]string{"current_password": "correct-horse-battery", "new_password": "a-new-long-password"}); r.Status != 204 {
		t.Fatalf("change: %d %s", r.Status, r.Raw)
	}
	if r := b.do("GET", "/me", nil, nil); r.Status != 401 {
		t.Fatalf("other sessions must end: %d", r.Status)
	}
	if r := a.do("GET", "/me", nil, nil); r.Status != 200 {
		t.Fatalf("the current session stays: %d", r.Status)
	}
}

func TestEnablingAnUnacceptedInvitationKeepsItInvited(t *testing.T) {
	e := newEnv(t)
	owner, _, _ := e.setup()
	inv := owner.write("POST", "/users", map[string]string{"email": "pending@example.test", "display_name": "Pending", "role": "Viewer", "scope": "all"})
	if inv.Status != 201 {
		t.Fatalf("invite: %d %s", inv.Status, inv.Raw)
	}
	id := inv.Body["user"].(map[string]any)["id"].(string)
	for _, state := range []string{"disabled", "active"} {
		if r := owner.write("PATCH", "/users/"+id, map[string]string{"state": state}); r.Status != 204 {
			t.Fatalf("%s: %d %s", state, r.Status, r.Raw)
		}
	}
	state := ""
	for _, u := range owner.do("GET", "/users", nil, nil).Body["items"].([]any) {
		if m := u.(map[string]any); m["id"] == id {
			state, _ = m["state"].(string)
		}
	}
	if state != "invited" {
		t.Fatalf("a person without a password must go back to invited, not active: %q", state)
	}
	guest := e.client()
	if r := guest.do("POST", "/auth/accept-invite", map[string]string{"invite_token": inv.Body["invite_token"].(string), "password": "another-long-password"}, nil); r.Status != 204 {
		t.Fatalf("the original link must still work: %d %s", r.Status, r.Raw)
	}
}
