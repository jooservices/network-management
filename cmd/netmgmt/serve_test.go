package main

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/jooservices/network-management/internal/platform/db"
	"github.com/jooservices/network-management/internal/platform/secret"
	"github.com/jooservices/network-management/migrations"
)

// server is a real netmgmt process started from a binary built by the test.
type server struct {
	t    *testing.T
	cmd  *exec.Cmd
	addr string
	done chan struct{} // closed when the process has exited
	err  error         // what Wait returned; valid after done is closed
}

func buildBinary(t *testing.T) string {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "netmgmt")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	return bin
}

func freePort(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	return l.Addr().String()
}

func start(t *testing.T, bin string, extraEnv ...string) *server {
	t.Helper()
	s := &server{t: t, addr: freePort(t), done: make(chan struct{})}
	s.cmd = exec.Command(bin)
	s.cmd.Env = append(os.Environ(), "NETMGMT_HTTP_ADDR="+s.addr, "NETMGMT_METRICS_ADDR=off", "NETMGMT_SHUTDOWN_TIMEOUT=30s")
	s.cmd.Env = append(s.cmd.Env, extraEnv...)
	if err := s.cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() { s.err = s.cmd.Wait(); close(s.done) }()
	t.Cleanup(func() {
		_ = s.cmd.Process.Kill() // a no-op error when the process has already exited
		<-s.done
	})
	return s
}

// get returns the status code and the decoded JSON body, waiting until the server answers.
func (s *server) get(path string) (int, map[string]any) {
	s.t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for {
		resp, err := http.Get("http://" + s.addr + path)
		if err == nil {
			defer func() { _ = resp.Body.Close() }()
			var body map[string]any
			_ = json.NewDecoder(resp.Body).Decode(&body)
			return resp.StatusCode, body
		}
		select {
		case <-s.done:
			s.t.Fatalf("the server exited early: %v", s.err)
		default:
		}
		if time.Now().After(deadline) {
			s.t.Fatalf("the server did not answer %s: %v", path, err)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func (s *server) stopWithSIGTERM() (exitCode int, took time.Duration) {
	s.t.Helper()
	begin := time.Now()
	if err := s.cmd.Process.Signal(syscall.SIGTERM); err != nil {
		s.t.Fatal(err)
	}
	select {
	case <-s.done:
		return s.cmd.ProcessState.ExitCode(), time.Since(begin)
	case <-time.After(35 * time.Second):
		s.t.Fatal("the process did not exit within the shutdown timeout")
		return 0, 0
	}
}

func TestTheServerStartsAnswersAndExitsOnSIGTERM(t *testing.T) {
	useOwnSchema(t)
	s := start(t, buildBinary(t))

	if code, body := s.get("/api/v1/health/live"); code != 200 || body["status"] != "live" {
		t.Fatalf("live: %d %v", code, body)
	}
	if code, body := s.get("/api/v1/health/ready"); code != 200 || body["status"] != "ready" {
		t.Fatalf("ready after start-up migrations: %d %v", code, body)
	}
	if code, body := s.get("/api/v1/version"); code != 200 || body["version"] == "" || body["commit"] == "" || body["built"] == "" {
		t.Fatalf("version: %d %v", code, body)
	}
	exit, took := s.stopWithSIGTERM()
	if exit != 0 || took > 30*time.Second {
		t.Fatalf("SIGTERM must end the process cleanly within 30 s: exit %d after %s", exit, took)
	}
}

// JOONETM-304: the schema was migrated by a newer image; the previous image must start and be ready.
func TestAnOlderImageStartsOnANewerSchemaAndIsReady(t *testing.T) {
	useOwnSchema(t)
	migrateWithAFutureVersion(t)
	s := start(t, buildBinary(t))
	if code, body := s.get("/api/v1/health/ready"); code != 200 || body["status"] != "ready" {
		t.Fatalf("a newer schema must not stop the older binary: %d %v", code, body)
	}
}

func TestWithoutStartUpMigrationsAnEmptyDatabaseIsNotReady(t *testing.T) {
	useOwnSchema(t)
	s := start(t, buildBinary(t), "NETMGMT_MIGRATE_ON_START=false")
	// the server answers liveness even though the database has no schema; setup of the database is left to `migrate up`
	deadline := time.Now().Add(20 * time.Second)
	for {
		code, body := s.get("/api/v1/health/ready")
		if code == 503 && body["status"] == "not_ready" {
			if failing, _ := body["failing"].(map[string]any); failing["schema"] != "failed" {
				t.Fatalf("the schema check must be the failing one: %v", body)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("want 503, got %d %v", code, body)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func migrateWithAFutureVersion(t *testing.T) {
	t.Helper()
	ctx := context.Background()
	pool, err := db.Open(ctx, secret.New(os.Getenv("NETMGMT_DATABASE_URL")))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := db.Migrate(ctx, pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "INSERT INTO goose_db_version (version_id, is_applied) VALUES (99999, true)"); err != nil {
		t.Fatal(err)
	}
}

// A POST with an Idempotency-Key is answered once: the repeat gets the stored response and is marked as a replay.
func TestARunningServerReplaysAPostWithTheSameIdempotencyKey(t *testing.T) {
	useOwnSchema(t)
	s := start(t, buildBinary(t))
	s.get("/api/v1/health/ready") // wait until it listens

	post := func(key string) (int, string, string) {
		req, _ := http.NewRequest(http.MethodPost, "http://"+s.addr+"/api/v1/auth/login", strings.NewReader(`{"email":"nobody@example.com","password":"wrong"}`))
		req.Header.Set("Content-Type", "application/json")
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, resp.Header.Get("Idempotent-Replayed"), string(b)
	}
	code1, replayed1, body1 := post("login-1")
	code2, replayed2, body2 := post("login-1")
	if code1 != 401 || replayed1 != "" || code2 != 401 || replayed2 != "true" || body1 != body2 {
		t.Fatalf("first %d %q %q, repeat %d %q %q", code1, replayed1, body1, code2, replayed2, body2)
	}
	if _, replayed, _ := post(""); replayed != "" {
		t.Fatal("a request without a key is never a replay")
	}
	if code, replayed, _ := post("bad key"); code != 400 || replayed != "" {
		t.Fatalf("an invalid key is refused: %d", code)
	}
}
