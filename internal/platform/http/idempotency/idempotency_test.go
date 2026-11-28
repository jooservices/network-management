package idempotency_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/platform/crypto"
	"github.com/jooservices/network-management/internal/platform/db/dbtest"
	"github.com/jooservices/network-management/internal/platform/http/idempotency"
)

// harness is a POST handler behind the middleware. The handler counts how often it really ran.
type harness struct {
	t       *testing.T
	pool    *pgxpool.Pool
	kek     *crypto.KEK
	now     time.Time
	mu      sync.Mutex
	runs    atomic.Int32
	handler func(w http.ResponseWriter, r *http.Request)
	h       http.Handler
	opts    idempotency.Options
}

func newHarness(t *testing.T, mutate ...func(*idempotency.Options)) *harness {
	t.Helper()
	kek, err := crypto.GenerateKEK()
	if err != nil {
		t.Fatal(err)
	}
	h := &harness{t: t, pool: dbtest.Pool(t), kek: kek, now: time.Date(2026, 11, 28, 9, 0, 0, 0, time.UTC)}
	h.handler = func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Location", "/api/v1/things/1")
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"id":"1"}`))
	}
	h.opts = idempotency.Options{
		Pool: h.pool, KEK: kek,
		Actor: func(r *http.Request) string { return r.Header.Get("X-Test-Actor") },
		Now:   func() time.Time { h.mu.Lock(); defer h.mu.Unlock(); return h.now },
	}
	for _, m := range mutate {
		m(&h.opts)
	}
	mw, err := idempotency.New(h.opts)
	if err != nil {
		t.Fatal(err)
	}
	h.h = mw(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.runs.Add(1)
		h.handler(w, r)
	}))
	return h
}

func (h *harness) advance(d time.Duration) { h.mu.Lock(); h.now = h.now.Add(d); h.mu.Unlock() }

type call struct{ method, path, key, actor, body string }

func (h *harness) do(c call) *httptest.ResponseRecorder {
	h.t.Helper()
	if c.method == "" {
		c.method = http.MethodPost
	}
	if c.path == "" {
		c.path = "/api/v1/things"
	}
	if c.actor == "" {
		c.actor = "user-1"
	}
	req := httptest.NewRequest(c.method, c.path, strings.NewReader(c.body))
	req.Header.Set("X-Test-Actor", c.actor)
	if c.key != "" {
		req.Header.Set(idempotency.Header, c.key)
	}
	rec := httptest.NewRecorder()
	h.h.ServeHTTP(rec, req)
	return rec
}

func problemCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var p struct{ Code string }
	_ = json.Unmarshal(rec.Body.Bytes(), &p)
	return p.Code
}

func TestARepeatGetsTheStoredResponseAndDoesNotRunTheHandlerAgain(t *testing.T) {
	h := newHarness(t)
	first := h.do(call{key: "k1", body: `{"name":"a"}`})
	again := h.do(call{key: "k1", body: `{"name":"a"}`})

	if first.Code != 201 || first.Header().Get(idempotency.ReplayedHeader) != "" {
		t.Fatalf("the first answer is the real one: %d %v", first.Code, first.Header())
	}
	if again.Code != 201 || again.Body.String() != first.Body.String() || again.Header().Get("Location") != "/api/v1/things/1" ||
		again.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("the repeat must be identical: %d %q %v", again.Code, again.Body.String(), again.Header())
	}
	if again.Header().Get(idempotency.ReplayedHeader) != "true" {
		t.Fatal("a replay says so")
	}
	if h.runs.Load() != 1 {
		t.Fatalf("the handler ran %d times, want 1", h.runs.Load())
	}
}

func TestADifferentBodyOrPathWithTheSameKeyIsRefused(t *testing.T) {
	h := newHarness(t)
	h.do(call{key: "k1", body: `{"name":"a"}`})
	for name, c := range map[string]call{
		"body": {key: "k1", body: `{"name":"b"}`},
		"path": {key: "k1", path: "/api/v1/other", body: `{"name":"a"}`},
	} {
		rec := h.do(c)
		if rec.Code != 422 || problemCode(t, rec) != "idempotency_key_reused" {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body.String())
		}
	}
	if h.runs.Load() != 1 {
		t.Fatalf("the handler must not run for a refused repeat: %d", h.runs.Load())
	}
}

func TestARepeatWhileTheFirstRequestRunsGets409(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	h := newHarness(t)
	h.handler = func(w http.ResponseWriter, _ *http.Request) {
		close(started)
		<-release
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte("done"))
	}
	first := make(chan *httptest.ResponseRecorder, 1)
	go func() { first <- h.do(call{key: "k1", body: "x"}) }()
	<-started

	rec := h.do(call{key: "k1", body: "x"})
	if rec.Code != 409 || problemCode(t, rec) != "idempotency_in_progress" {
		t.Fatalf("want 409 idempotency_in_progress, got %d %s", rec.Code, rec.Body.String())
	}
	close(release)
	if r := <-first; r.Code != 201 {
		t.Fatalf("the first request finishes normally: %d", r.Code)
	}
	if rec := h.do(call{key: "k1", body: "x"}); rec.Code != 201 || rec.Body.String() != "done" || rec.Header().Get(idempotency.ReplayedHeader) != "true" {
		t.Fatalf("after it finished the repeat is a replay: %d %q", rec.Code, rec.Body.String())
	}
	if h.runs.Load() != 1 {
		t.Fatalf("one run only: %d", h.runs.Load())
	}
}

func TestAServerErrorIsNotStoredSoTheClientMayRetry(t *testing.T) {
	h := newHarness(t)
	fail := true
	good := h.handler
	h.handler = func(w http.ResponseWriter, r *http.Request) {
		if fail {
			http.Error(w, "boom", http.StatusInternalServerError)
			return
		}
		good(w, r)
	}
	if rec := h.do(call{key: "k1", body: "x"}); rec.Code != 500 {
		t.Fatalf("first: %d", rec.Code)
	}
	fail = false
	rec := h.do(call{key: "k1", body: "x"})
	if rec.Code != 201 || rec.Header().Get(idempotency.ReplayedHeader) != "" {
		t.Fatalf("the retry runs the handler again: %d %v", rec.Code, rec.Header())
	}
	if h.runs.Load() != 2 {
		t.Fatalf("handler runs: %d", h.runs.Load())
	}
}

func TestAClientErrorIsStoredAndReplayed(t *testing.T) {
	h := newHarness(t)
	h.handler = func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "invalid", http.StatusUnprocessableEntity) }
	h.do(call{key: "k1", body: "x"})
	if rec := h.do(call{key: "k1", body: "x"}); rec.Code != 422 || rec.Header().Get(idempotency.ReplayedHeader) != "true" {
		t.Fatalf("a 4xx answer is part of the contract of the request: %d %v", rec.Code, rec.Header())
	}
}

func TestTwoActorsMayUseTheSameKey(t *testing.T) {
	h := newHarness(t)
	a := h.do(call{key: "same", actor: "user-a", body: "x"})
	b := h.do(call{key: "same", actor: "user-b", body: "x"})
	if a.Header().Get(idempotency.ReplayedHeader) != "" || b.Header().Get(idempotency.ReplayedHeader) != "" || h.runs.Load() != 2 {
		t.Fatalf("keys of two actors must not collide: runs %d", h.runs.Load())
	}
}

func TestARowIsKeptFor24HoursAndThenTheKeyIsFreeAgain(t *testing.T) {
	h := newHarness(t)
	h.do(call{key: "k1", body: "x"})
	h.advance(idempotency.TTL - time.Minute)
	if rec := h.do(call{key: "k1", body: "x"}); rec.Header().Get(idempotency.ReplayedHeader) != "true" {
		t.Fatal("still stored just before 24 hours")
	}
	h.advance(2 * time.Minute)
	rec := h.do(call{key: "k1", body: "y"}) // another body: an expired key is not reused, it is new
	if rec.Code != 201 || rec.Header().Get(idempotency.ReplayedHeader) != "" || h.runs.Load() != 2 {
		t.Fatalf("after 24 hours the key is new: %d runs %d", rec.Code, h.runs.Load())
	}
}

func TestDeleteExpiredRemovesOnlyExpiredRowsInBatches(t *testing.T) {
	h := newHarness(t)
	for _, k := range []string{"k1", "k2", "k3"} {
		h.do(call{key: k, body: "x"})
	}
	h.advance(idempotency.TTL + time.Hour)
	h.do(call{key: "fresh", body: "x"})
	ctx := context.Background()
	n, err := idempotency.DeleteExpired(ctx, h.pool, h.now, 2)
	if err != nil || n != 2 {
		t.Fatalf("a batch of 2: %d %v", n, err)
	}
	if n, err = idempotency.DeleteExpired(ctx, h.pool, h.now, 2); err != nil || n != 1 {
		t.Fatalf("the last expired row: %d %v", n, err)
	}
	var left int
	_ = h.pool.QueryRow(ctx, "SELECT count(*) FROM idempotency_keys").Scan(&left)
	if left != 1 {
		t.Fatalf("the row that has not expired stays: %d", left)
	}
}

func TestTheKeyMustBeOneVisibleASCIIValueOfAtMost255Characters(t *testing.T) {
	h := newHarness(t)
	for name, key := range map[string]string{
		"too long": strings.Repeat("a", 256), "space": "has space", "non ascii": "khóa", "control": "a\tb",
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/things", nil)
		req.Header.Set(idempotency.Header, key)
		rec := httptest.NewRecorder()
		h.h.ServeHTTP(rec, req)
		if rec.Code != 400 || problemCode(t, rec) != "invalid_idempotency_key" {
			t.Errorf("%s: %d %s", name, rec.Code, rec.Body.String())
		}
	}
	empty := httptest.NewRequest(http.MethodPost, "/api/v1/things", nil)
	empty.Header.Set(idempotency.Header, "")
	if rec := httptest.NewRecorder(); func() int { h.h.ServeHTTP(rec, empty); return rec.Code }() != 400 {
		t.Error("an empty key is refused")
	}
	two := httptest.NewRequest(http.MethodPost, "/api/v1/things", nil)
	two.Header.Add(idempotency.Header, "a")
	two.Header.Add(idempotency.Header, "b")
	if rec := httptest.NewRecorder(); func() int { h.h.ServeHTTP(rec, two); return rec.Code }() != 400 {
		t.Error("two keys are refused")
	}
	if rec := h.do(call{key: strings.Repeat("a", 255), body: "x"}); rec.Code != 201 {
		t.Errorf("255 characters are allowed: %d", rec.Code)
	}
	if h.runs.Load() != 1 {
		t.Fatalf("an invalid key never reaches the handler: %d", h.runs.Load())
	}
}

func TestRequestsWithoutAKeyOrThatAreNotPostPassThrough(t *testing.T) {
	h := newHarness(t)
	h.do(call{body: "x"})
	h.do(call{body: "x"})
	h.do(call{method: http.MethodPut, key: "k1", body: "x"})
	h.do(call{method: http.MethodPut, key: "k1", body: "x"})
	if h.runs.Load() != 4 {
		t.Fatalf("the handler runs every time: %d", h.runs.Load())
	}
	var rows int
	_ = h.pool.QueryRow(context.Background(), "SELECT count(*) FROM idempotency_keys").Scan(&rows)
	if rows != 0 {
		t.Fatalf("nothing is stored: %d", rows)
	}
}

func TestAHandlerThatReadsTheBodyStillSeesIt(t *testing.T) {
	h := newHarness(t)
	var got string
	h.handler = func(w http.ResponseWriter, r *http.Request) {
		var buf bytes.Buffer
		_, _ = buf.ReadFrom(r.Body)
		got = buf.String()
		w.WriteHeader(http.StatusCreated)
	}
	h.do(call{key: "k1", body: `{"a":1}`})
	if got != `{"a":1}` {
		t.Fatalf("the handler must still read the body: %q", got)
	}
}

func TestARequestBodyOverTheLimitIsRefused(t *testing.T) {
	h := newHarness(t, func(o *idempotency.Options) { o.MaxRequestBody = 10 })
	rec := h.do(call{key: "k1", body: strings.Repeat("x", 11)})
	if rec.Code != 413 || problemCode(t, rec) != "request_too_large" || h.runs.Load() != 0 {
		t.Fatalf("%d %s runs %d", rec.Code, rec.Body.String(), h.runs.Load())
	}
	if rec := h.do(call{key: "k2", body: strings.Repeat("x", 10)}); rec.Code != 201 {
		t.Fatalf("exactly the limit is allowed: %d", rec.Code)
	}
}

func TestAResponseTooLargeToKeepIsSentButNotStored(t *testing.T) {
	h := newHarness(t, func(o *idempotency.Options) { o.MaxResponseBody = 8 })
	h.handler = func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("0123456789"))
	}
	if rec := h.do(call{key: "k1", body: "x"}); rec.Body.String() != "0123456789" {
		t.Fatalf("the client still gets the whole response: %q", rec.Body.String())
	}
	h.do(call{key: "k1", body: "x"})
	if h.runs.Load() != 2 {
		t.Fatalf("a response that was not stored runs again: %d", h.runs.Load())
	}
}

func TestAPanicReleasesTheKey(t *testing.T) {
	h := newHarness(t)
	h.handler = func(http.ResponseWriter, *http.Request) { panic("boom") }
	func() {
		defer func() { _ = recover() }()
		h.do(call{key: "k1", body: "x"})
	}()
	h.handler = func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusCreated) }
	if rec := h.do(call{key: "k1", body: "x"}); rec.Code != 201 || h.runs.Load() != 2 {
		t.Fatalf("after a panic the key is free: %d runs %d", rec.Code, h.runs.Load())
	}
}

func TestARequestThatNeverFinishedBlocksItsKeyOnlyForTheLeaseTime(t *testing.T) {
	h := newHarness(t, func(o *idempotency.Options) { o.InProgressTimeout = time.Minute })
	_, err := h.pool.Exec(context.Background(), `INSERT INTO idempotency_keys (actor, key, method, path, body_sha256, state, created_at, expires_at)
		VALUES ('user-1', 'k1', 'POST', '/api/v1/things', '\x00', 'in_progress', $1, $2)`, h.now.Add(-30*time.Second), h.now.Add(idempotency.TTL))
	if err != nil {
		t.Fatal(err)
	}
	if rec := h.do(call{key: "k1", body: "x"}); rec.Code != 422 && rec.Code != 409 {
		t.Fatalf("within the lease the key is held: %d", rec.Code)
	}
	h.advance(2 * time.Minute)
	if rec := h.do(call{key: "k1", body: "x"}); rec.Code != 201 {
		t.Fatalf("an abandoned request no longer blocks: %d", rec.Code)
	}
}

// The stored answer may hold a secret (a revealed credential, a new token): the table must hold it only sealed.
func TestTheStoredResponseIsSealed(t *testing.T) {
	h := newHarness(t)
	h.handler = func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Set-Cookie", "nm_session=TOPSECRETCOOKIE")
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"token":"TOPSECRETTOKEN"}`))
	}
	h.do(call{key: "k1", body: "x"})
	var raw []byte
	if err := h.pool.QueryRow(context.Background(), "SELECT response FROM idempotency_keys").Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if len(raw) == 0 || bytes.Contains(raw, []byte("TOPSECRET")) {
		t.Fatalf("the response must be stored sealed: %q", raw)
	}
	if rec := h.do(call{key: "k1", body: "x"}); !strings.Contains(rec.Body.String(), "TOPSECRETTOKEN") || rec.Header().Get("Set-Cookie") == "" {
		t.Fatal("the replay returns the unsealed response")
	}
}

func TestARowCopiedToAnotherKeyCannotBeOpened(t *testing.T) {
	h := newHarness(t)
	h.do(call{key: "k1", body: "x"})
	_, err := h.pool.Exec(context.Background(), `INSERT INTO idempotency_keys (actor, key, method, path, body_sha256, state, status, response, created_at, expires_at)
		SELECT actor, 'k2', method, path, body_sha256, state, status, response, created_at, expires_at FROM idempotency_keys WHERE key = 'k1'`)
	if err != nil {
		t.Fatal(err)
	}
	if rec := h.do(call{key: "k2", body: "x"}); rec.Code != 500 {
		t.Fatalf("a sealed response is bound to its key: %d %s", rec.Code, rec.Body.String())
	}
}

func TestNewNeedsItsParts(t *testing.T) {
	for name, o := range map[string]idempotency.Options{"nothing": {}, "no actor": {Pool: &pgxpool.Pool{}, KEK: &crypto.KEK{}}} {
		if _, err := idempotency.New(o); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
}

func TestActorFromCredentialsNeverStoresTheCredential(t *testing.T) {
	actor := idempotency.ActorFromCredentials("nm_session")
	cookie := httptest.NewRequest(http.MethodPost, "/", nil)
	cookie.AddCookie(&http.Cookie{Name: "nm_session", Value: "SESSIONVALUE"})
	bearer := httptest.NewRequest(http.MethodPost, "/", nil)
	bearer.Header.Set("Authorization", "Bearer nmt_TOKENVALUE")
	anon := httptest.NewRequest(http.MethodPost, "/", nil)
	anon.RemoteAddr = "203.0.113.9:51234"
	v6 := httptest.NewRequest(http.MethodPost, "/", nil)
	v6.RemoteAddr = "[2001:db8::1]:443"
	bare := httptest.NewRequest(http.MethodPost, "/", nil)
	bare.RemoteAddr = "localhost"

	got := map[string]string{"cookie": actor(cookie), "bearer": actor(bearer), "anon": actor(anon), "v6": actor(v6), "bare": actor(bare)}
	if !strings.HasPrefix(got["cookie"], "session:") || !strings.HasPrefix(got["bearer"], "token:") || got["anon"] != "ip:203.0.113.9" || got["v6"] != "ip:2001:db8::1" || got["bare"] != "ip:localhost" {
		t.Fatalf("actors: %v", got)
	}
	for k, v := range got {
		if strings.Contains(v, "SESSIONVALUE") || strings.Contains(v, "TOKENVALUE") {
			t.Fatalf("%s: the credential must not be in the actor: %s", k, v)
		}
	}
	if actor(cookie) != got["cookie"] || got["cookie"] == got["bearer"] {
		t.Fatal("the actor is stable and distinct per credential")
	}
	emptyBearer := httptest.NewRequest(http.MethodPost, "/", nil)
	emptyBearer.Header.Set("Authorization", "Bearer ")
	emptyBearer.RemoteAddr = "198.51.100.2:1"
	if actor(emptyBearer) != "ip:198.51.100.2" {
		t.Fatal("an empty bearer falls back to the address")
	}
}

func TestTheRowCarriesTheOrganisationWhenOneExists(t *testing.T) {
	h := newHarness(t)
	ctx := context.Background()
	h.do(call{key: "before", body: "x"})
	var org *string
	if err := h.pool.QueryRow(ctx, "SELECT org_id::text FROM idempotency_keys WHERE key = 'before'").Scan(&org); err != nil || org != nil {
		t.Fatalf("before the first setup there is no organisation: %v %v", org, err)
	}
	var id string
	if err := h.pool.QueryRow(ctx, "INSERT INTO orgs (id, name) VALUES (gen_random_uuid(), 'Lab') RETURNING id::text").Scan(&id); err != nil {
		t.Fatal(err)
	}
	h.do(call{key: "after", body: "x"})
	if err := h.pool.QueryRow(ctx, "SELECT org_id::text FROM idempotency_keys WHERE key = 'after'").Scan(&org); err != nil || org == nil || *org != id {
		t.Fatalf("the row names the organisation: %v %v", org, err)
	}
}
