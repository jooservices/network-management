// Package dbtest gives integration tests their own PostgreSQL schema, so packages can run in parallel against one test database.
package dbtest

import (
	"context"
	"fmt"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/platform/db"
	"github.com/jooservices/network-management/internal/platform/secret"
	"github.com/jooservices/network-management/migrations"
)

// Pool returns a pool bound to a fresh schema with every migration applied. It skips the test when
// NETMGMT_TEST_DATABASE_URL is not set. Point that variable only at the project's test database.
func Pool(t testing.TB) *pgxpool.Pool {
	t.Helper()
	pool := EmptyPool(t)
	if _, err := db.Migrate(context.Background(), pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	return pool
}

// EmptyPool is like Pool but applies no migrations.
func EmptyPool(t testing.TB) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("NETMGMT_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("NETMGMT_TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	admin, err := db.Open(ctx, secret.New(url))
	if err != nil {
		t.Fatal(err)
	}
	schema := "t_" + uuid.NewString()[:8]
	if _, err := admin.Exec(ctx, fmt.Sprintf("CREATE SCHEMA %s", schema)); err != nil {
		t.Fatal(err)
	}
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal("invalid test database url")
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema + ",public"
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pool.Close()
		_, _ = admin.Exec(ctx, fmt.Sprintf("DROP SCHEMA %s CASCADE", schema))
		admin.Close()
	})
	return pool
}
