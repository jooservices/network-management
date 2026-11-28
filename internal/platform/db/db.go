// Package db opens the PostgreSQL pool and applies the embedded migrations.
package db

import (
	"context"
	"database/sql"
	"fmt"
	"io/fs"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/jooservices/network-management/internal/platform/secret"
)

// Option changes how Open builds the pool.
type Option func(*pgxpool.Config)

// WithMaxConns sets the largest number of connections the pool opens.
func WithMaxConns(n int32) Option {
	return func(c *pgxpool.Config) { c.MaxConns = n }
}

// WithStatementTimeout makes PostgreSQL cancel any statement that runs longer than d. Zero leaves it off.
func WithStatementTimeout(d time.Duration) Option {
	return func(c *pgxpool.Config) {
		if d > 0 {
			c.ConnConfig.RuntimeParams["statement_timeout"] = strconv.FormatInt(d.Milliseconds(), 10)
		}
	}
}

// Open connects to PostgreSQL and checks the connection.
func Open(ctx context.Context, url secret.Secret, opts ...Option) (*pgxpool.Pool, error) {
	if !url.IsSet() {
		return nil, fmt.Errorf("database url is not set (NETMGMT_DATABASE_URL)")
	}
	cfg, err := pgxpool.ParseConfig(url.Reveal())
	if err != nil {
		// pgx error text may contain the url; never wrap it with the url itself.
		return nil, fmt.Errorf("open database pool: invalid configuration")
	}
	for _, o := range opts {
		o(cfg)
	}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, fmt.Errorf("open database pool: invalid configuration")
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("connect to database: %w", sanitize(err))
	}
	return pool, nil
}

// sanitize keeps the error kind but drops text that could carry credentials.
func sanitize(err error) error { return fmt.Errorf("%T", err) }

// Ready is a readiness check for the pool.
func Ready(pool *pgxpool.Pool) func(context.Context) error {
	return func(ctx context.Context) error { return pool.Ping(ctx) }
}

// SchemaCurrent is a readiness check: the database schema is at least as new as the newest migration embedded in this binary.
// A schema that is ahead (the previous image was started after a newer one migrated it) passes.
func SchemaCurrent(pool *pgxpool.Pool, fsys fs.FS) (func(context.Context) error, error) {
	p, err := goose.NewProvider(goose.DialectPostgres, stdlib.OpenDBFromPool(pool), fsys)
	if err != nil {
		return nil, fmt.Errorf("prepare migrations: %w", err)
	}
	sources := p.ListSources()
	if len(sources) == 0 {
		return nil, fmt.Errorf("no migrations are embedded")
	}
	newest := sources[len(sources)-1].Version
	return func(ctx context.Context) error {
		var have int64
		err := pool.QueryRow(ctx, "SELECT COALESCE(MAX(version_id), 0) FROM goose_db_version WHERE is_applied").Scan(&have)
		if err != nil {
			return fmt.Errorf("read schema version: %w", err)
		}
		if have < newest {
			return fmt.Errorf("schema version %d is behind %d", have, newest)
		}
		return nil
	}, nil
}

// MigrateLockKey is the PostgreSQL advisory lock that serialises schema changes. Two instances that start together, or two test
// packages that share a database, would otherwise race: `CREATE EXTENSION IF NOT EXISTS` is not safe when it runs twice at once and
// fails with a duplicate key on pg_extension. The lock is session-level, so a process that dies releases it.
const MigrateLockKey int64 = 0x6e6d6d6967726174 // "nmmigrat"

// underMigrationLock runs fn while holding MigrateLockKey. Waiting for the lock honours ctx. The lock uses its own connection, not one
// of the pool, so a pool of one connection still works.
func underMigrationLock[T any](ctx context.Context, pool *pgxpool.Pool, fn func() (T, error)) (T, error) {
	var zero T
	conn, err := pgx.ConnectConfig(ctx, pool.Config().ConnConfig.Copy())
	if err != nil {
		return zero, fmt.Errorf("connect for the migration lock: %w", sanitize(err))
	}
	defer func() { _ = conn.Close(context.WithoutCancel(ctx)) }() // closing the session also releases the lock
	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock($1)", MigrateLockKey); err != nil {
		return zero, fmt.Errorf("wait for the migration lock: %w", err)
	}
	return fn()
}

// Migrate applies every pending migration found in fsys and returns how many it applied. Only one Migrate or Rollback runs at a time
// against a database; the others wait.
func Migrate(ctx context.Context, pool *pgxpool.Pool, fsys fs.FS) (int, error) {
	return underMigrationLock(ctx, pool, func() (int, error) {
		sqlDB := stdlib.OpenDBFromPool(pool)
		defer func() { _ = sqlDB.Close() }()
		return migrate(ctx, sqlDB, fsys)
	})
}

func migrate(ctx context.Context, sqlDB *sql.DB, fsys fs.FS) (int, error) {
	p, err := goose.NewProvider(goose.DialectPostgres, sqlDB, fsys)
	if err != nil {
		return 0, fmt.Errorf("prepare migrations: %w", err)
	}
	res, err := p.Up(ctx)
	if err != nil {
		return len(res), fmt.Errorf("apply migrations: %w", err)
	}
	return len(res), nil
}

// Rollback undoes the most recently applied migration and returns its version. It takes the same lock as Migrate.
func Rollback(ctx context.Context, pool *pgxpool.Pool, fsys fs.FS) (int64, error) {
	return underMigrationLock(ctx, pool, func() (int64, error) {
		sqlDB := stdlib.OpenDBFromPool(pool)
		defer func() { _ = sqlDB.Close() }()
		p, err := goose.NewProvider(goose.DialectPostgres, sqlDB, fsys)
		if err != nil {
			return 0, fmt.Errorf("prepare migrations: %w", err)
		}
		res, err := p.Down(ctx)
		if err != nil {
			return 0, fmt.Errorf("roll back the last migration: %w", err)
		}
		return res.Source.Version, nil
	})
}

// MigrationStatus is one embedded migration and whether the database has applied it.
type MigrationStatus struct {
	Version int64
	Name    string
	Applied bool
}

// Status lists the embedded migrations in order with their state in the database.
func Status(ctx context.Context, pool *pgxpool.Pool, fsys fs.FS) ([]MigrationStatus, error) {
	sqlDB := stdlib.OpenDBFromPool(pool)
	defer func() { _ = sqlDB.Close() }()
	p, err := goose.NewProvider(goose.DialectPostgres, sqlDB, fsys)
	if err != nil {
		return nil, fmt.Errorf("prepare migrations: %w", err)
	}
	rows, err := p.Status(ctx)
	if err != nil {
		return nil, fmt.Errorf("read migration status: %w", err)
	}
	out := make([]MigrationStatus, 0, len(rows))
	for _, r := range rows {
		out = append(out, MigrationStatus{Version: r.Source.Version, Name: r.Source.Path, Applied: r.State == goose.StateApplied})
	}
	return out, nil
}
