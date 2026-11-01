// Command netmgmt is the Network Management service: one binary that serves the API and the web app.
package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/platform/config"
	"github.com/jooservices/network-management/internal/platform/db"
	"github.com/jooservices/network-management/internal/platform/events"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
	"github.com/jooservices/network-management/internal/platform/jobs"
	"github.com/jooservices/network-management/internal/platform/log"
	"github.com/jooservices/network-management/internal/version"
	"github.com/jooservices/network-management/internal/webui"
	"github.com/jooservices/network-management/migrations"
)

func main() {
	if len(os.Args) > 1 && (os.Args[1] == "version" || os.Args[1] == "--version") {
		v := version.Get()
		fmt.Printf("netmgmt %s (commit %s, built %s)\n", v.Version, v.Commit, v.Built)
		return
	}
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "netmgmt:", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	logger := log.New(os.Stdout, cfg.LogLevel)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	if cfg.MigrateOnStart {
		n, err := db.Migrate(ctx, pool, migrations.FS)
		if err != nil {
			return err
		}
		logger.Info("migrations applied", "count", n)
	}

	bus := events.New()
	runner := jobs.NewRunner(pool, logger, jobs.Options{Grace: cfg.ShutdownTimeout})
	scheduler := jobs.NewScheduler(pool, logger, 0)
	_ = bus // modules receive the bus when they are added
	go func() {
		if err := runner.Run(ctx); err != nil {
			logger.Warn("job runner stopped", "error", err.Error())
		}
	}()
	go scheduler.Run(ctx)

	ready := nhttp.NewReadiness()
	ready.Add("database", db.Ready(pool))
	h := nhttp.NewRouter(nhttp.Options{Log: logger, Readiness: ready, Mount: func(chi.Router) {}, Web: webui.FS()})
	logger.Info("netmgmt starting", "version", version.Version, "commit", version.Commit, "env", cfg.Environment)
	return nhttp.Serve(ctx, cfg.HTTPAddr, h, cfg.ShutdownTimeout, logger)
}
