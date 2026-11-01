package obs_test

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/obs"
	"github.com/jooservices/network-management/internal/platform/apptest"
	"github.com/jooservices/network-management/internal/platform/crypto"
	plog "github.com/jooservices/network-management/internal/platform/log"
)

type m = map[string]any

func TestLogLinesNeverContainSecrets(t *testing.T) {
	var buf bytes.Buffer
	l := plog.New(&buf, "info")
	const canary = "CANARY-s3cr3t-77"
	l.Info("login", "password", canary, "apiKey", canary, "authKey", canary, "privKey", canary, "community", canary, "token", canary, "Authorization", canary, "user", "viet")
	l.With("snmp_community", canary).Info("scan", "group", slogGroup(canary))
	out := buf.String()
	if strings.Contains(out, canary) {
		t.Fatalf("a secret reached the log: %s", out)
	}
	if !strings.Contains(out, "[redacted]") || !strings.Contains(out, `"user":"viet"`) {
		t.Fatalf("redaction marks the key and leaves the rest: %s", out)
	}
}

func slogGroup(v string) any { return map[string]string{"x": "y"} }

func TestMetricsComeFromTheInternalListenerAndCountRequests(t *testing.T) {
	var metrics *obs.Metrics
	app := apptest.New(t, func(api chi.Router, a *apptest.App) {
		metrics = obs.New(a.Pool)
		inventory.New(a.Pool, nil).Routes(api)
	})
	// the public listener never serves /metrics
	if r := app.Owner.Do("GET", "/metrics", nil, nil); r.Status != 404 {
		t.Fatalf("public /api/v1/metrics: %d", r.Status)
	}
	res, err := http.Get(app.Server.URL + "/metrics")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 404 {
		t.Fatalf("public /metrics: %d", res.StatusCode)
	}
	app.Owner.Write("POST", "/nodes", m{"name": "n1", "type": "server"})
	// serve the metrics the way main does, on its own port
	srv := httptest.NewServer(metrics.Handler())
	defer srv.Close()
	rs, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(rs.Body)
	rs.Body.Close()
	body := string(b)
	for _, want := range []string{"go_goroutines", "nm_nodes{status=\"unknown\"} 1", "nm_db_size_bytes", "nm_checker_lag_seconds", "nm_db_connections"} {
		if !strings.Contains(body, want) {
			t.Errorf("metrics lack %q", want)
		}
	}
	// the middleware labels requests by route pattern, not by raw path
	h := metrics.Middleware(func(r *http.Request) string { return "/nodes/{id}" })(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/nodes/12345", nil))
	rs2 := httptest.NewRecorder()
	metrics.Handler().ServeHTTP(rs2, httptest.NewRequest("GET", "/metrics", nil))
	if !strings.Contains(rs2.Body.String(), `nm_http_requests_total{code="2xx",method="GET",route="/nodes/{id}"} 1`) || strings.Contains(rs2.Body.String(), "12345") {
		t.Fatalf("request counter: %s", rs2.Body.String())
	}
	if err := metrics.Serve(context.Background(), ""); err != nil {
		t.Fatal("an empty address turns the listener off")
	}
}

func TestSystemInfoAndBackupHeartbeat(t *testing.T) {
	app := apptest.New(t, func(api chi.Router, a *apptest.App) { obs.NewSystem(a.Pool, a.Clock).Routes(api) })
	r := app.Owner.Get("/system/info")
	if r.Status != 200 || r.Body["dbSizeBytes"].(float64) <= 0 || r.Body["sinkStatus"] != "not_configured" || r.Body["lastBackupAt"] != nil || r.Body["jobQueueDepth"] == nil {
		t.Fatalf("info: %d %s", r.Status, r.Raw)
	}
	if x := app.User("Operator", "all").Get("/system/info"); x.Status != 403 {
		t.Fatalf("an Operator is refused: %d", x.Status)
	}
	at := app.Now.Add(-time.Hour).UTC().Truncate(time.Second)
	hb := app.Owner.Write("POST", "/system/backup-heartbeat", m{"at": at})
	if hb.Status != 200 {
		t.Fatalf("heartbeat: %d %s", hb.Status, hb.Raw)
	}
	got := app.Owner.Get("/system/info").Body["lastBackupAt"].(string)
	if !strings.HasPrefix(got, at.Format("2006-01-02T15:04:05")) {
		t.Fatalf("last backup: %s want %s", got, at)
	}
	if x := app.Owner.Write("POST", "/system/backup-heartbeat", m{"at": app.Now.Add(24 * time.Hour)}); x.Status != 422 {
		t.Fatalf("future time: %d", x.Status)
	}
	if x := app.Owner.Write("POST", "/system/backup-heartbeat", nil); x.Status != 200 {
		t.Fatalf("no body means now: %d %s", x.Status, x.Raw)
	}
	if x := app.User("Viewer", "all").Write("POST", "/system/backup-heartbeat", nil); x.Status != 403 {
		t.Fatalf("Viewer: %d", x.Status)
	}
}

func TestKEKReadiness(t *testing.T) {
	if err := obs.KEKCheck(nil)(context.Background()); err == nil {
		t.Fatal("a missing KEK must fail readiness")
	}
	k, _ := crypto.GenerateKEK()
	if err := obs.KEKCheck(k)(context.Background()); err != nil {
		t.Fatalf("a working KEK passes: %v", err)
	}
}
