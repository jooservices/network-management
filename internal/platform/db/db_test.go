package db_test

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jooservices/network-management/internal/platform/db"
	"github.com/jooservices/network-management/internal/platform/secret"
	"github.com/jooservices/network-management/migrations"
)

// These tests need a real PostgreSQL. Set NETMGMT_TEST_DATABASE_URL to the project's test database; without it they are skipped.
func testURL(t *testing.T) secret.Secret {
	t.Helper()
	u := os.Getenv("NETMGMT_TEST_DATABASE_URL")
	if u == "" {
		t.Skip("NETMGMT_TEST_DATABASE_URL not set")
	}
	return secret.New(u)
}

func TestOpenRefusesEmptyURL(t *testing.T) {
	if _, err := db.Open(context.Background(), secret.New("")); err == nil {
		t.Fatal("empty url must be refused")
	}
}

func TestOpenDoesNotLeakCredentials(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, err := db.Open(ctx, secret.New("postgres://user:topsecretpw@127.0.0.1:1/none?connect_timeout=1"))
	if err == nil {
		t.Fatal("expected a connection error")
	}
	if s := err.Error(); strings.Contains(s, "topsecretpw") || strings.Contains(s, "user:") {
		t.Fatalf("error leaked credentials: %s", s)
	}
}

func TestMigrateIsRepeatable(t *testing.T) {
	ctx := context.Background()
	pool, err := db.Open(ctx, testURL(t))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, "DROP TABLE IF EXISTS app_meta, goose_db_version CASCADE"); err != nil {
		t.Fatal(err)
	}
	n, err := db.Migrate(ctx, pool, migrations.FS)
	if err != nil || n < 1 {
		t.Fatalf("first run must apply migrations: %d %v", n, err)
	}
	n, err = db.Migrate(ctx, pool, migrations.FS)
	if err != nil || n != 0 {
		t.Fatalf("second run must apply nothing: %d %v", n, err)
	}
	var v string
	if err := pool.QueryRow(ctx, "SELECT value FROM app_meta WHERE key='schema_generation'").Scan(&v); err != nil || v != "1" {
		t.Fatalf("baseline row missing: %q %v", v, err)
	}
	if err := db.Ready(pool)(ctx); err != nil {
		t.Fatal(err)
	}
}
