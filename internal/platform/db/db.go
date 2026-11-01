// Package db opens the PostgreSQL pool and applies the embedded migrations.
package db

import (
	"context"
	"database/sql"
	"fmt"
	"io/fs"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/jooservices/network-management/internal/platform/secret"
)

// Open connects to PostgreSQL and checks the connection.
func Open(ctx context.Context, url secret.Secret) (*pgxpool.Pool, error) {
	if !url.IsSet() {
		return nil, fmt.Errorf("database url is not set (NETMGMT_DATABASE_URL)")
	}
	pool, err := pgxpool.New(ctx, url.Reveal())
	if err != nil {
		// pgx error text may contain the url; never wrap it with the url itself.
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

// Migrate applies every pending migration found in fsys and returns how many it applied.
func Migrate(ctx context.Context, pool *pgxpool.Pool, fsys fs.FS) (int, error) {
	sqlDB := stdlib.OpenDBFromPool(pool)
	defer func() { _ = sqlDB.Close() }()
	return migrate(ctx, sqlDB, fsys)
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
