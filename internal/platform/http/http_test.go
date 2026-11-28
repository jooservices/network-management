package http_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/go-chi/chi/v5"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
	"github.com/jooservices/network-management/internal/platform/http/api"
	"github.com/jooservices/network-management/internal/version"
)

func router(t *testing.T, o nhttp.Options) http.Handler {
	t.Helper()
	o.Log = slog.New(slog.NewJSONHandler(io.Discard, nil))
	return nhttp.NewRouter(o)
}

func get(h http.Handler, path string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	return rec
}

func TestHealthAndVersion(t *testing.T) {
	h := router(t, nhttp.Options{})
	for _, p := range []string{"/api/v1/health/live", "/api/v1/health/ready", "/api/v1/version"} {
		if rec := get(h, p); rec.Code != 200 {
			t.Errorf("%s: want 200 got %d", p, rec.Code)
		}
	}
	var v map[string]string
	_ = json.Unmarshal(get(h, "/api/v1/version").Body.Bytes(), &v)
	if v["version"] == "" || v["commit"] == "" || v["built"] == "" {
		t.Fatalf("version needs version, commit and built: %v", v)
	}
	if get(h, "/healthz").Code != 404 {
		t.Fatal("only /api/v1/health/* exists")
	}
}

func TestReadinessFailsWhenACheckFails(t *testing.T) {
	rd := nhttp.NewReadiness()
	rd.Add("database", func(context.Context) error { return errors.New("down") })
	rd.Add("vault", func(context.Context) error { return nil })
	rec := get(router(t, nhttp.Options{Readiness: rd}), "/api/v1/health/ready")
	if rec.Code != 503 {
		t.Fatalf("want 503 got %d", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "database") || strings.Contains(rec.Body.String(), "down") {
		t.Fatalf("must name the failing check and hide the error text: %s", rec.Body.String())
	}
}

func TestProblemDetailsOnUnknownRouteAndPanic(t *testing.T) {
	h := router(t, nhttp.Options{Mount: func(r chi.Router) {
		r.Get("/boom", func(http.ResponseWriter, *http.Request) { panic("secret-internal-detail") })
	}})
	rec := get(h, "/api/v1/nope")
	if rec.Code != 404 || rec.Header().Get("Content-Type") != "application/problem+json" {
		t.Fatalf("404 must be a problem: %d %s", rec.Code, rec.Header().Get("Content-Type"))
	}
	rec = get(h, "/api/v1/boom")
	if rec.Code != 500 || strings.Contains(rec.Body.String(), "secret-internal-detail") {
		t.Fatalf("panic must be a 500 problem that hides the cause: %d %s", rec.Code, rec.Body.String())
	}
	var p nhttp.Problem
	_ = json.Unmarshal(rec.Body.Bytes(), &p)
	if p.Code != "internal_error" || p.Status != 500 || p.Title == "" {
		t.Fatalf("problem fields: %+v", p)
	}
}

func TestRequestIDAndSecurityHeaders(t *testing.T) {
	h := router(t, nhttp.Options{})
	rec := get(h, "/api/v1/version")
	if rec.Header().Get("X-Request-ID") == "" || rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("headers: %v", rec.Header())
	}
	req := httptest.NewRequest(http.MethodGet, "/api/v1/version", nil)
	req.Header.Set("X-Request-ID", "abc-123")
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req)
	if rec2.Header().Get("X-Request-ID") != "abc-123" {
		t.Fatal("a sane incoming request id must be kept")
	}
}

func TestWebAppFallsBackToIndex(t *testing.T) {
	web := fstest.MapFS{"index.html": {Data: []byte("<h1>app</h1>")}, "assets/a.js": {Data: []byte("js")}}
	h := router(t, nhttp.Options{Web: web})
	if rec := get(h, "/inventory/42"); rec.Code != 200 || !strings.Contains(rec.Body.String(), "<h1>app</h1>") {
		t.Fatalf("client route must serve index: %d %s", rec.Code, rec.Body.String())
	}
	if rec := get(h, "/assets/a.js"); rec.Body.String() != "js" {
		t.Fatalf("static file: %s", rec.Body.String())
	}
	if rec := get(h, "/api/v1/missing"); rec.Code != 404 || !strings.Contains(rec.Header().Get("Content-Type"), "problem") {
		t.Fatal("api 404 must stay a problem, not the web app")
	}
}

func TestThePlatformEndpointsAnswerWithTheGeneratedModels(t *testing.T) {
	rd := nhttp.NewReadiness()
	rd.Add("database", func(context.Context) error { return nil })
	h := router(t, nhttp.Options{Readiness: rd})

	var live, ready api.Status
	_ = json.Unmarshal(get(h, "/api/v1/health/live").Body.Bytes(), &live)
	_ = json.Unmarshal(get(h, "/api/v1/health/ready").Body.Bytes(), &ready)
	if live.Status != "live" || ready.Status != "ready" || ready.Checks == nil || (*ready.Checks)[0] != "database" {
		t.Fatalf("status bodies: %+v %+v", live, ready)
	}
	var v api.Version
	if err := json.Unmarshal(get(h, "/api/v1/version").Body.Bytes(), &v); err != nil || v.Version == "" || v.Commit == "" {
		t.Fatalf("version body: %+v %v", v, err)
	}
	var down api.Status
	rd.Add("database", func(context.Context) error { return errors.New("down") })
	rec := get(h, "/api/v1/health/ready")
	_ = json.Unmarshal(rec.Body.Bytes(), &down)
	if rec.Code != 503 || down.Status != "not_ready" || down.Failing == nil || (*down.Failing)["database"] != "failed" {
		t.Fatalf("not ready body: %d %+v", rec.Code, down)
	}
}

func TestAnUnknownBuildTimeFallsBackToTheEpoch(t *testing.T) {
	old := version.Built
	version.Built = "not-a-time"
	defer func() { version.Built = old }()
	var v api.Version
	if err := json.Unmarshal(get(router(t, nhttp.Options{}), "/api/v1/version").Body.Bytes(), &v); err != nil || v.Built.Unix() != 0 {
		t.Fatalf("a build without ldflags reports the epoch: %+v %v", v, err)
	}
}
