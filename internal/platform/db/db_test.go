package db_test

import (
	"context"
	"os"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jooservices/network-management/internal/platform/db"
	"github.com/jooservices/network-management/internal/platform/db/dbtest"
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
	pool := dbtest.EmptyPool(t)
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

func TestOpenAppliesPoolOptions(t *testing.T) {
	ctx := context.Background()
	pool, err := db.Open(ctx, testURL(t), db.WithMaxConns(3), db.WithStatementTimeout(2*time.Second))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if got := pool.Config().MaxConns; got != 3 {
		t.Fatalf("max connections: want 3 got %d", got)
	}
	var timeout string
	if err := pool.QueryRow(ctx, "SHOW statement_timeout").Scan(&timeout); err != nil || timeout != "2s" {
		t.Fatalf("statement timeout: want 2s got %q %v", timeout, err)
	}
}

func TestOpenRefusesAnUnparsableURL(t *testing.T) {
	_, err := db.Open(context.Background(), secret.New("postgres://user:topsecretpw@host:notaport/db"))
	if err == nil || strings.Contains(err.Error(), "topsecretpw") {
		t.Fatalf("want a refusal that hides the url, got %v", err)
	}
}

func TestSchemaCurrentFollowsTheEmbeddedMigrations(t *testing.T) {
	ctx := context.Background()
	pool := dbtest.EmptyPool(t)
	check, err := db.SchemaCurrent(pool, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	if check(ctx) == nil {
		t.Fatal("an unmigrated database is not ready")
	}
	if _, err := db.Migrate(ctx, pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	if err := check(ctx); err != nil {
		t.Fatalf("a migrated database is ready: %v", err)
	}
}

// The rollback case of JOONETM-304: the schema was migrated by a newer image, then the previous image starts.
func TestAnOlderBinaryStartsOnANewerSchema(t *testing.T) {
	ctx := context.Background()
	pool := dbtest.EmptyPool(t)
	if _, err := db.Migrate(ctx, pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "INSERT INTO goose_db_version (version_id, is_applied) VALUES (99999, true)"); err != nil {
		t.Fatal(err)
	}
	n, err := db.Migrate(ctx, pool, migrations.FS)
	if err != nil || n != 0 {
		t.Fatalf("start-up migration must be a no-op on a newer schema: applied %d, error %v", n, err)
	}
	check, err := db.SchemaCurrent(pool, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	if err := check(ctx); err != nil {
		t.Fatalf("readiness must pass on a newer schema: %v", err)
	}
}

func TestSchemaBehindTheBinaryIsNotReady(t *testing.T) {
	ctx := context.Background()
	pool := dbtest.EmptyPool(t)
	first := fstest.MapFS{"00001_baseline.sql": migrationFile(t, "00001_baseline.sql")}
	if _, err := db.Migrate(ctx, pool, first); err != nil {
		t.Fatal(err)
	}
	check, err := db.SchemaCurrent(pool, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	if check(ctx) == nil {
		t.Fatal("a schema behind the binary is not ready")
	}
}

func TestSchemaCurrentRefusesAnEmptyMigrationSet(t *testing.T) {
	pool := dbtest.EmptyPool(t)
	if _, err := db.SchemaCurrent(pool, fstest.MapFS{"readme.txt": &fstest.MapFile{}}); err == nil {
		t.Fatal("a binary without migrations cannot judge readiness")
	}
}

func TestRollbackUndoesTheLastMigrationAndStatusShowsIt(t *testing.T) {
	ctx := context.Background()
	pool := dbtest.EmptyPool(t)
	applied, err := db.Migrate(ctx, pool, migrations.FS)
	if err != nil {
		t.Fatal(err)
	}
	before, err := db.Status(ctx, pool, migrations.FS)
	if err != nil || len(before) != applied {
		t.Fatalf("status lists every embedded migration: %d rows, %d applied, %v", len(before), applied, err)
	}
	for _, m := range before {
		if !m.Applied {
			t.Fatalf("migration %d must be applied", m.Version)
		}
	}
	version, err := db.Rollback(ctx, pool, migrations.FS)
	if err != nil || version != before[len(before)-1].Version {
		t.Fatalf("rollback must undo the newest migration: %d %v", version, err)
	}
	after, _ := db.Status(ctx, pool, migrations.FS)
	if after[len(after)-1].Applied {
		t.Fatal("the newest migration must be pending after the rollback")
	}
	if n, err := db.Migrate(ctx, pool, migrations.FS); err != nil || n != 1 {
		t.Fatalf("the migration applies again (up after down): %d %v", n, err)
	}
}

func TestRollbackWithNothingAppliedFails(t *testing.T) {
	pool := dbtest.EmptyPool(t)
	if _, err := db.Rollback(context.Background(), pool, migrations.FS); err == nil {
		t.Fatal("there is nothing to roll back")
	}
}

func migrationFile(t *testing.T, name string) *fstest.MapFile {
	t.Helper()
	b, err := migrations.FS.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	return &fstest.MapFile{Data: b}
}

// holdMigrationLock takes the migration lock from another connection and returns the function that releases it.
func holdMigrationLock(t *testing.T) (release func()) {
	t.Helper()
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, testURL(t).Reveal())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock($1)", db.MigrateLockKey); err != nil {
		t.Fatal(err)
	}
	var once sync.Once
	release = func() { once.Do(func() { _ = conn.Close(ctx) }) } // closing the session releases the lock
	t.Cleanup(release)
	return release
}

func TestMigrateWaitsWhileAnotherSessionHoldsTheLock(t *testing.T) {
	ctx := context.Background()
	pool := dbtest.EmptyPool(t)
	release := holdMigrationLock(t)

	done := make(chan error, 1)
	go func() { _, err := db.Migrate(ctx, pool, migrations.FS); done <- err }()
	select {
	case err := <-done:
		t.Fatalf("Migrate must wait for the lock, it returned: %v", err)
	case <-time.After(500 * time.Millisecond):
	}
	release()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("after the lock is free Migrate runs: %v", err)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("Migrate did not continue after the lock was released")
	}
	check, err := db.SchemaCurrent(pool, migrations.FS)
	if err != nil || check(ctx) != nil {
		t.Fatalf("the migrations were applied: %v", err)
	}
}

func TestRollbackAlsoWaitsForTheLock(t *testing.T) {
	ctx := context.Background()
	pool := dbtest.EmptyPool(t)
	if _, err := db.Migrate(ctx, pool, migrations.FS); err != nil {
		t.Fatal(err)
	}
	release := holdMigrationLock(t)

	done := make(chan error, 1)
	go func() { _, err := db.Rollback(ctx, pool, migrations.FS); done <- err }()
	select {
	case err := <-done:
		t.Fatalf("Rollback must wait for the lock, it returned: %v", err)
	case <-time.After(500 * time.Millisecond):
	}
	release()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("after the lock is free Rollback runs: %v", err)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("Rollback did not continue after the lock was released")
	}
}

func TestWaitingForTheMigrationLockHonoursTheContext(t *testing.T) {
	pool := dbtest.EmptyPool(t)
	holdMigrationLock(t)

	ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
	defer cancel()
	begin := time.Now()
	_, err := db.Migrate(ctx, pool, migrations.FS)
	if err == nil || time.Since(begin) > 10*time.Second {
		t.Fatalf("a wait that outlives the context must fail promptly: %v after %s", err, time.Since(begin))
	}
	if n, _ := db.Status(context.Background(), pool, migrations.FS); len(n) > 0 && n[0].Applied {
		t.Fatal("nothing may be applied by a migration that never got the lock")
	}
}

func TestMigrationsThatStartTogetherDoNotCollide(t *testing.T) {
	const instances = 6
	pools := make([]*pgxpool.Pool, instances)
	for i := range pools {
		pools[i] = dbtest.EmptyPool(t) // each has its own schema but they share the database and its extensions
	}
	errs := make(chan error, instances)
	var start sync.WaitGroup
	start.Add(1)
	for _, p := range pools {
		go func() {
			start.Wait()
			_, err := db.Migrate(context.Background(), p, migrations.FS)
			errs <- err
		}()
	}
	start.Done()
	for i := 0; i < instances; i++ {
		if err := <-errs; err != nil {
			t.Fatalf("concurrent migration failed: %v", err)
		}
	}
}

func TestTheLockDoesNotNeedASecondPoolConnection(t *testing.T) {
	ctx := context.Background()
	pool, err := db.Open(ctx, testURL(t), db.WithMaxConns(1))
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, "CREATE SCHEMA IF NOT EXISTS lock_one_conn"); err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = pool.Exec(ctx, "DROP SCHEMA lock_one_conn CASCADE") }()
	if _, err := pool.Exec(ctx, "SET search_path TO lock_one_conn,public"); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { _, err := db.Migrate(ctx, pool, migrations.FS); done <- err }()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(60 * time.Second):
		t.Fatal("a pool of one connection must not deadlock on the migration lock")
	}
}
