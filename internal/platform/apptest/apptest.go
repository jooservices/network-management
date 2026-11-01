// Package apptest boots the service pieces for HTTP integration tests of any module: a database schema, the identity service, a
// signed-in Owner, and helpers to create users of other roles. Use it only from tests.
package apptest

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/crypto"
	"github.com/jooservices/network-management/internal/platform/db/dbtest"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

// App is a running test instance.
type App struct {
	T        *testing.T
	Pool     *pgxpool.Pool
	Identity *identity.Service
	KEK      *crypto.KEK
	Server   *httptest.Server
	Now      time.Time
	Owner    *Client
	// Clock is the app's time source; modules under test should use it so tests can move time.
	Clock func() time.Time
	// OwnerTOTP is the Owner's authenticator secret, so tests can produce valid codes (advance Now by 30 s between uses).
	OwnerTOTP string
	n         int
}

// Client is a browser-like caller with its own cookies.
type Client struct {
	app     *App
	Cookies map[string]string
}

// Resp is a decoded response.
type Resp struct {
	Status int
	Header http.Header
	Body   map[string]any
	Raw    string
}

// Code returns the problem code of the response ("" when none).
func (r Resp) Code() string { s, _ := r.Body["code"].(string); return s }

// New starts an app. mount adds the module routes under /api/v1 (already behind the sign-in check); it receives the app, whose
// Pool, Identity, KEK and Clock the module under test should share.
func New(t *testing.T, mount func(api chi.Router, a *App)) *App {
	t.Helper()
	pool := dbtest.Pool(t)
	kek, _ := crypto.GenerateKEK()
	a := &App{T: t, Pool: pool, KEK: kek, Now: time.Now().UTC()}
	a.Clock = func() time.Time { return a.Now }
	log := slog.New(slog.NewJSONHandler(io.Discard, nil))
	a.Identity = identity.New(pool, kek, log, a.Clock)
	r := nhttp.NewRouter(nhttp.Options{Log: log, Mount: func(api chi.Router) {
		a.Identity.Routes(api)
		if mount != nil {
			api.Group(func(g chi.Router) {
				g.Use(a.Identity.Protect)
				mount(g, a)
			})
		}
	}})
	a.Server = httptest.NewServer(r)
	t.Cleanup(a.Server.Close)
	a.Owner = a.setupOwner()
	return a
}

// NewClient returns a caller with no cookies.
func (a *App) NewClient() *Client { return &Client{app: a, Cookies: map[string]string{}} }

func (a *App) setupOwner() *Client {
	tok, err := a.Identity.RotateSetupToken(bg())
	if err != nil {
		a.T.Fatal(err)
	}
	c := a.NewClient()
	b := c.Do("POST", "/setup/begin", map[string]string{"setup_token": tok, "org_name": "JOO Lab", "owner_display_name": "Viet Vu", "email": "jooservices@gmail.com", "password": "correct-horse-battery"}, nil)
	if b.Status != 201 {
		a.T.Fatalf("setup begin: %d %s", b.Status, b.Raw)
	}
	a.OwnerTOTP = b.Body["totp_secret"].(string)
	code, _ := identity.TOTPCode(a.OwnerTOTP, a.Now)
	if r := c.Do("POST", "/setup/complete", map[string]string{"setup_id": b.Body["setup_id"].(string), "totp_code": code}, nil); r.Status != 201 {
		a.T.Fatalf("setup complete: %d %s", r.Status, r.Raw)
	}
	return c
}

// User creates a person with the role and scope ("all" or "zone:<name>"), signs them in and returns their client.
// TOTP is switched on directly in the database so tests do not need the enrolment dance.
func (a *App) User(role, scope string) *Client {
	a.T.Helper()
	a.n++
	email := role + string(rune('a'+a.n)) + "@example.test"
	r := a.Owner.Write("POST", "/users", map[string]string{"email": email, "display_name": role + " " + email, "role": role, "scope": scope})
	if r.Status != 201 {
		a.T.Fatalf("invite: %d %s", r.Status, r.Raw)
	}
	c := a.NewClient()
	if x := c.Do("POST", "/auth/accept-invite", map[string]string{"invite_token": r.Body["invite_token"].(string), "password": "another-long-password"}, nil); x.Status != 204 {
		a.T.Fatalf("accept: %d %s", x.Status, x.Raw)
	}
	// Sign in first (no authenticator yet, so the password step gives a session), then mark TOTP as enabled so the
	// forced-enrolment gate does not block the test user.
	if x := c.Do("POST", "/auth/login", map[string]string{"email": email, "password": "another-long-password"}, nil); x.Status != 200 || c.Cookies[identity.SessionCookie] == "" {
		a.T.Fatalf("login: %d %s", x.Status, x.Raw)
	}
	if _, err := a.Pool.Exec(bg(), `UPDATE users SET totp_enabled=true WHERE lower(email)=lower($1)`, email); err != nil {
		a.T.Fatal(err)
	}
	return c
}

// Do sends a request under /api/v1 with the client's cookies and the given extra headers.
func (c *Client) Do(method, path string, body any, hdr map[string]string) Resp {
	c.app.T.Helper()
	var rd io.Reader
	if body != nil {
		var b []byte
		switch v := body.(type) {
		case []byte:
			b = v
		default:
			b, _ = json.Marshal(body)
		}
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, c.app.Server.URL+"/api/v1"+path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range c.Cookies {
		req.AddCookie(&http.Cookie{Name: k, Value: v})
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		c.app.T.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	for _, ck := range res.Cookies() {
		if ck.MaxAge < 0 || ck.Value == "" {
			delete(c.Cookies, ck.Name)
		} else {
			c.Cookies[ck.Name] = ck.Value
		}
	}
	out := Resp{Status: res.StatusCode, Header: res.Header, Raw: string(raw)}
	_ = json.Unmarshal(raw, &out.Body)
	return out
}

// Get is a GET.
func (c *Client) Get(path string) Resp { c.app.T.Helper(); return c.Do("GET", path, nil, nil) }

// Write sends a state-changing request with the CSRF header.
func (c *Client) Write(method, path string, body any) Resp {
	c.app.T.Helper()
	return c.Do(method, path, body, map[string]string{"X-CSRF-Token": c.Cookies[identity.CSRFCookie]})
}

// WriteIf is Write with an If-Match header.
func (c *Client) WriteIf(method, path string, body any, etag string) Resp {
	c.app.T.Helper()
	return c.Do(method, path, body, map[string]string{"X-CSRF-Token": c.Cookies[identity.CSRFCookie], "If-Match": etag})
}

// OwnerCode returns a fresh authenticator code for the Owner. Each call moves the clock 31 seconds on, because a code works once.
func (a *App) OwnerCode() string {
	a.Now = a.Now.Add(31 * time.Second)
	c, _ := identity.TOTPCode(a.OwnerTOTP, a.Now)
	return c
}
