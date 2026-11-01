// Command netmgmt is the Network Management service: one binary that serves the API and the web app.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/auditapi"
	"github.com/jooservices/network-management/internal/catalog"
	"github.com/jooservices/network-management/internal/discovery"
	"github.com/jooservices/network-management/internal/discovery/fingerprint"
	"github.com/jooservices/network-management/internal/hypervisor"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/jobsapi"
	"github.com/jooservices/network-management/internal/live"
	"github.com/jooservices/network-management/internal/obs"
	"github.com/jooservices/network-management/internal/onboarding"
	"github.com/jooservices/network-management/internal/platform/config"
	"github.com/jooservices/network-management/internal/platform/crypto"
	"github.com/jooservices/network-management/internal/platform/db"
	"github.com/jooservices/network-management/internal/platform/events"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
	"github.com/jooservices/network-management/internal/platform/jobs"
	"github.com/jooservices/network-management/internal/platform/log"
	"github.com/jooservices/network-management/internal/platform/retention"
	"github.com/jooservices/network-management/internal/seed"
	"github.com/jooservices/network-management/internal/settings"
	"github.com/jooservices/network-management/internal/status"
	"github.com/jooservices/network-management/internal/topology"
	"github.com/jooservices/network-management/internal/vault"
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
	if len(os.Args) > 2 && os.Args[1] == "setup" && os.Args[2] == "token" {
		if err := setupToken(); err != nil {
			fmt.Fprintln(os.Stderr, "netmgmt:", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 2 && os.Args[1] == "kek" && os.Args[2] == "create" {
		k, err := crypto.GenerateKEK()
		if err != nil {
			fmt.Fprintln(os.Stderr, "netmgmt:", err)
			os.Exit(1)
		}
		fmt.Println(k.Base64()) // the key itself goes to stdout only; its id goes to stderr so it can be noted without the key
		fmt.Fprintln(os.Stderr, "key id:", k.ID)
		return
	}
	if len(os.Args) > 2 && os.Args[1] == "vault" && os.Args[2] == "rotate-kek" {
		if err := rotateKEK(os.Args[3:]); err != nil {
			fmt.Fprintln(os.Stderr, "netmgmt:", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 2 && os.Args[1] == "seed" && os.Args[2] == "sample-lab" {
		if err := seedSampleLab(); err != nil {
			fmt.Fprintln(os.Stderr, "netmgmt:", err)
			os.Exit(1)
		}
		return
	}
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "netmgmt:", err)
		os.Exit(1)
	}
}

// seedSampleLab implements `netmgmt seed sample-lab`: it loads the fictional sample lab and can be repeated safely. It refuses to
// run when the environment is production, because the data is fictional.
func seedSampleLab() error {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	if cfg.Environment == "production" {
		return errors.New("the sample lab is fictional data; it is not loaded in production")
	}
	ctx := context.Background()
	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	res, err := seed.SampleLab(ctx, inventory.New(pool, nil))
	if err != nil {
		return err
	}
	fmt.Printf("sample lab: %d devices, %d links, %d zones, %d locations, %d subnets added; %d devices already present\n", res.Nodes, res.Links, res.Zones, res.Locations, res.Subnets, res.Skipped)
	return nil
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
	go func() {
		if err := runner.Run(ctx); err != nil {
			logger.Warn("job runner stopped", "error", err.Error())
		}
	}()
	go scheduler.Run(ctx)
	setts := settings.New(pool)
	retention.RegisterBuiltins(pool, 30)
	retention.Register("status.check_results", func(c context.Context) (int, error) { return setts.Int(c, "retention.check_results_days") },
		func(c context.Context, t time.Time) (int, error) {
			return retention.DeleteBatch(c, pool, "check_results", "at", "", t)
		})
	retention.Register("status.events", func(c context.Context) (int, error) { return setts.Int(c, "retention.status_events_days") },
		func(c context.Context, t time.Time) (int, error) {
			return retention.DeleteBatch(c, pool, "status_events", "ended_at", "AND ended_at IS NOT NULL", t)
		})
	runner.Register("platform.retention", func(c context.Context, _ jobs.Job, _ jobs.Progress) error {
		for _, r := range retention.RunAll(c, time.Now()) {
			logger.Info("retention", "handler", r.Name, "deleted", r.Deleted, "error", r.Error)
		}
		return nil
	})
	if err := jobs.EnsureSchedule(ctx, pool, jobs.Schedule{Name: "platform.retention", JobKind: "platform.retention", Every: 24 * time.Hour, Description: "Delete rows older than their retention period (the audit log is never touched)"}); err != nil {
		logger.Warn("retention schedule not created", "error", err.Error())
	}
	metrics := obs.New(pool)
	go func() {
		if err := metrics.Serve(ctx, cfg.MetricsAddr); err != nil {
			logger.Warn("metrics listener stopped", "error", err.Error())
		}
	}()
	var prober status.Prober = status.NetProber{}
	if os.Getenv("NETMGMT_STATUS_PROBER") == "lab" { // the simulated lab: everything answers, nothing touches the network
		prober = status.NewLab()
	}
	go status.NewEngine(pool, prober, bus, setts, logger, nil).Run(ctx)
	statusAPI := status.NewAPI(pool, nil)
	topologyAPI := topology.New(pool, bus)
	hub := live.New(statusAPI, bus, statusAPI.Summary, nil, logger)
	go hub.Run(ctx)

	kek, err := loadKEK(cfg, logger)
	if err != nil {
		return err
	}
	ident := identity.New(pool, kek, logger, nil)
	ident.OrgTimeZone = func(ctx context.Context) string {
		v, err := setts.Get(ctx, "organisation.time_zone")
		z, _ := v.(string)
		if err != nil {
			return ""
		}
		return z
	}
	if v, err := catalog.New(pool).LoadPack(ctx); err != nil {
		logger.Error("catalog pack not loaded", "err", err)
	} else {
		logger.Info("catalog pack loaded", "version", v)
	}
	if req, err := ident.SetupRequired(ctx); err == nil && req {
		if tok, err := ident.RotateSetupToken(ctx); err == nil {
			logger.Warn("Setup token: " + tok + " (valid until setup is completed)")
		}
	}

	ready := nhttp.NewReadiness()
	ready.Add("database", db.Ready(pool))
	ready.Add("kek", obs.KEKCheck(kek))
	h := nhttp.NewRouter(nhttp.Options{Log: logger, Readiness: ready, Middleware: []func(http.Handler) http.Handler{metrics.Middleware(func(r *http.Request) string {
		if rc := chi.RouteContext(r.Context()); rc != nil {
			return rc.RoutePattern()
		}
		return ""
	})}, Mount: func(api chi.Router) {
		ident.Routes(api)
		api.With(live.BearerFromSubprotocol).Group(func(g chi.Router) {
			g.Use(ident.Protect)
			inventory.New(pool, bus).Routes(g)
			vlt := vault.New(pool, kek, ident, nil)
			vlt.Prober = prober
			vlt.Routes(g)
			inv := inventory.New(pool, bus)
			hv := hypervisor.New(pool, inv, vlt, bus, nil)
			if os.Getenv("NETMGMT_STATUS_PROBER") == "lab" {
				hypervisor.EnableLab()
			}
			hv.Routes(g)
			disc := discovery.New(pool, bus, inv, setts, prober, logger)
			disc.Routes(g)
			if os.Getenv("NETMGMT_STATUS_PROBER") == "lab" { // simulated lab: a few known observations so recognition can be tested
				disc.SetObserver(labObserver())
			}
			go disc.Run(ctx)
			go hv.Run(ctx)
			setts.Routes(g)
			statusAPI.Routes(g)
			topologyAPI.Routes(g)
			hub.Routes(g)
			auditapi.New(pool).Routes(g)
			jobsapi.New(pool).Routes(g)
			onboarding.New(pool, true).Routes(g)
			obs.NewSystem(pool, nil).Routes(g)
			catalog.New(pool).Routes(g)
		})
	}, Web: webui.FS()})
	logger.Info("netmgmt starting", "version", version.Version, "commit", version.Commit, "env", cfg.Environment)
	return nhttp.Serve(ctx, cfg.HTTPAddr, h, cfg.ShutdownTimeout, logger)
}

// labObserver pre-loads what the simulated lab "sees" on 10.99.7.0/24: two recognisable devices, one weak guess (HP LaserJet, suggested) and one unknown host.
func labObserver() *discovery.LabObserver {
	o := discovery.NewLabObserver()
	o.Set("10.99.7.1", fingerprint.Observation{SysObjectID: "1.3.6.1.4.1.7367.1", SysDescr: "DrayTek Vigor3912S DrayOS 4.4.7", OpenPorts: []int{22, 443}})
	o.Set("10.99.7.4", fingerprint.Observation{SysObjectID: "1.3.6.1.4.1.6574.1", SysDescr: "Synology DS925+ DSM 7.2", OpenPorts: []int{22, 5000, 5001}})
	o.Set("10.99.7.6", fingerprint.Observation{SysDescr: "HP LaserJet Pro M404", OpenPorts: []int{9100}})
	o.Set("10.99.7.9", fingerprint.Observation{OpenPorts: []int{8080}})
	return o
}

// loadKEK reads the vault key. On a local machine a missing key file is created; anywhere else it is an error, because a new key
// would make every stored secret unreadable.
func loadKEK(cfg config.Config, logger *slog.Logger) (*crypto.KEK, error) {
	path := cfg.KEKFile
	if path == "" {
		if cfg.Environment != "local" {
			return nil, fmt.Errorf("NETMGMT_KEK_FILE is required outside the local environment")
		}
		path = ".tmp/netmgmt.kek"
	}
	if _, err := os.Stat(path); os.IsNotExist(err) {
		if cfg.Environment != "local" {
			return nil, fmt.Errorf("KEK file %s does not exist; create it once with the documented key ceremony", path)
		}
		k, err := crypto.GenerateKEK()
		if err != nil {
			return nil, err
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return nil, err
		}
		if err := crypto.SaveKEKFile(path, k); err != nil {
			return nil, err
		}
		logger.Warn("created a new local KEK file; back it up if this data matters", "path", path, "kek_id", k.ID)
	}
	return crypto.LoadKEKFile(path)
}

// setupToken implements `netmgmt setup token`: it prints a fresh setup token, or refuses once setup is done.
func setupToken() error {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	ctx := context.Background()
	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	kek, err := loadKEK(cfg, log.New(os.Stderr, "warn"))
	if err != nil {
		return err
	}
	tok, err := identity.New(pool, kek, log.New(os.Stderr, "warn"), nil).RotateSetupToken(ctx)
	if errors.Is(err, identity.ErrSetupCompleted) {
		return errors.New("Setup already completed")
	}
	if err != nil {
		return err
	}
	fmt.Println(tok)
	return nil
}

// rotateKEK implements `netmgmt vault rotate-kek --old <file> --new <file>`: every sealed secret is re-wrapped from the old key to
// the new one. It can be stopped and run again. Afterwards point NETMGMT_KEK_FILE at the new file and restart.
func rotateKEK(args []string) error {
	var oldPath, newPath string
	for i := 0; i+1 < len(args); i += 2 {
		switch args[i] {
		case "--old":
			oldPath = args[i+1]
		case "--new":
			newPath = args[i+1]
		}
	}
	if oldPath == "" || newPath == "" {
		return errors.New("usage: netmgmt vault rotate-kek --old <key file> --new <key file>")
	}
	oldKEK, err := crypto.LoadKEKFile(oldPath)
	if err != nil {
		return err
	}
	newKEK, err := crypto.LoadKEKFile(newPath)
	if err != nil {
		return err
	}
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	ctx := context.Background()
	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()
	n, err := vault.New(pool, newKEK, nil, nil).RotateKEK(ctx, oldKEK, newKEK, nil)
	if err != nil {
		return err
	}
	fmt.Printf("re-wrapped %d secrets from key %s to key %s; now set NETMGMT_KEK_FILE to the new file and restart\n", n, oldKEK.ID, newKEK.ID)
	return nil
}
