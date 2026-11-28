package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/config"
	"github.com/jooservices/network-management/internal/platform/crypto"
	"github.com/jooservices/network-management/internal/platform/db"
	"github.com/jooservices/network-management/internal/platform/icmp"
	"github.com/jooservices/network-management/internal/platform/log"
	"github.com/jooservices/network-management/internal/seed"
	"github.com/jooservices/network-management/internal/vault"
	"github.com/jooservices/network-management/internal/version"
	"github.com/jooservices/network-management/migrations"
)

// exitUsage is the exit code of a command line that names no command or an unknown one.
const exitUsage = 2

// usageError is a command line the program cannot act on. It is reported with the list of commands.
type usageError struct{ msg string }

func (e usageError) Error() string { return e.msg }

// command runs one sub-command with the arguments that follow its name.
type command func(args []string) error

// echoFunc sends one ICMP echo request; icmp.Pinger.Echo is the real one.
type echoFunc func(ctx context.Context, addr netip.Addr, timeout time.Duration) (time.Duration, error)

// cli holds what the commands write to, so tests can read it, and the ICMP sender, so tests can replace it.
type cli struct {
	out, errOut io.Writer
	echo        echoFunc // nil means a real raw-socket echo
}

// commands is the whole command line: `netmgmt <command> [<subcommand>] [options]`. With no command the service starts, as before.
func (c cli) commands() map[string]command {
	return map[string]command{
		"serve":   func([]string) error { return serve() },
		"version": func([]string) error { return c.version() },
		"migrate": group("migrate", map[string]command{"up": c.migrateUp, "down": c.migrateDown, "status": c.migrateStatus}),
		"setup":   group("setup", map[string]command{"token": func([]string) error { return c.setupToken() }}),
		"diag":    group("diag", map[string]command{"icmp": c.diagICMP}),
		"kek":     group("kek", map[string]command{"create": func([]string) error { return c.kekCreate() }}),
		"vault":   group("vault", map[string]command{"rotate-kek": c.rotateKEK}),
		"seed":    group("seed", map[string]command{"sample-lab": func([]string) error { return c.seedSampleLab() }}),
	}
}

// group makes a command out of subcommands: its first argument picks one.
func group(name string, subs map[string]command) command {
	return func(args []string) error {
		if len(args) == 0 {
			return usageError{fmt.Sprintf("%s needs one of: %s", name, names(subs))}
		}
		sub, ok := subs[args[0]]
		if !ok {
			return usageError{fmt.Sprintf("%s: unknown subcommand %q; use one of: %s", name, args[0], names(subs))}
		}
		return sub(args[1:])
	}
}

func names(m map[string]command) string {
	out := make([]string, 0, len(m))
	for n := range m {
		out = append(out, n)
	}
	sort.Strings(out)
	return strings.Join(out, ", ")
}

// execute runs the command line and returns the process exit code.
func (c cli) execute(args []string) int {
	cmds := c.commands()
	run := cmds["serve"]
	if len(args) > 0 {
		name := args[0]
		if name == "--version" {
			name = "version"
		}
		cmd, ok := cmds[name]
		if !ok {
			fmt.Fprintf(c.errOut, "netmgmt: unknown command %q; use one of: %s\n", args[0], names(cmds))
			return exitUsage
		}
		run, args = cmd, args[1:]
	}
	err := run(args)
	var usage usageError
	switch {
	case err == nil:
		return 0
	case errors.As(err, &usage):
		fmt.Fprintln(c.errOut, "netmgmt:", usage.msg)
		return exitUsage
	default:
		fmt.Fprintln(c.errOut, "netmgmt:", err)
		return 1
	}
}

// openDB opens the pool with the limits of the configuration.
func openDB(ctx context.Context, cfg config.Config) (*pgxpool.Pool, error) {
	return db.Open(ctx, cfg.DatabaseURL, db.WithMaxConns(cfg.DBMaxConns), db.WithStatementTimeout(cfg.DBStatementTimeout))
}

// withDB loads the configuration, opens the database and runs fn; the pool is closed afterwards.
func withDB(fn func(ctx context.Context, cfg config.Config, pool *pgxpool.Pool) error) error {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}
	ctx := context.Background()
	pool, err := openDB(ctx, cfg)
	if err != nil {
		return err
	}
	defer pool.Close()
	return fn(ctx, cfg, pool)
}

// diagICMP implements `netmgmt diag icmp <ip>`: one raw ICMP echo, prints the round trip. It changes nothing on the device. It needs
// the NET_RAW capability; the image carries it as a file capability and the container must be started with it (JOONETM-306).
func (c cli) diagICMP(args []string) error {
	if len(args) != 1 {
		return usageError{"usage: netmgmt diag icmp <ip>"}
	}
	addr, err := netip.ParseAddr(args[0])
	if err != nil {
		return usageError{fmt.Sprintf("%q is not an IP address", args[0])}
	}
	echo := c.echo
	if echo == nil {
		echo = icmp.Pinger{}.Echo
	}
	const wait = 2 * time.Second
	rtt, err := echo(context.Background(), addr, wait)
	switch {
	case errors.Is(err, icmp.ErrTimeout):
		return fmt.Errorf("no reply from %s within %s", addr, wait)
	case err != nil:
		return err
	}
	_, err = fmt.Fprintf(c.out, "reply from %s: time=%.3f ms\n", addr, float64(rtt.Microseconds())/1000)
	return err
}

func (c cli) version() error {
	v := version.Get()
	_, err := fmt.Fprintf(c.out, "netmgmt %s (commit %s, built %s)\n", v.Version, v.Commit, v.Built)
	return err
}

// migrateUp implements `netmgmt migrate up`: it applies every pending migration.
func (c cli) migrateUp([]string) error {
	return withDB(func(ctx context.Context, _ config.Config, pool *pgxpool.Pool) error {
		n, err := db.Migrate(ctx, pool, migrations.FS)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(c.out, "applied %d migration(s)\n", n)
		return err
	})
}

// migrateDown implements `netmgmt migrate down`: it undoes the newest migration only.
func (c cli) migrateDown([]string) error {
	return withDB(func(ctx context.Context, _ config.Config, pool *pgxpool.Pool) error {
		v, err := db.Rollback(ctx, pool, migrations.FS)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(c.out, "rolled back migration %d\n", v)
		return err
	})
}

// migrateStatus implements `netmgmt migrate status`: one line per embedded migration.
func (c cli) migrateStatus([]string) error {
	return withDB(func(ctx context.Context, _ config.Config, pool *pgxpool.Pool) error {
		rows, err := db.Status(ctx, pool, migrations.FS)
		if err != nil {
			return err
		}
		for _, m := range rows {
			state := "pending"
			if m.Applied {
				state = "applied"
			}
			if _, err := fmt.Fprintf(c.out, "%-8s %s\n", state, m.Name); err != nil {
				return err
			}
		}
		return nil
	})
}

// kekCreate implements `netmgmt kek create`: the key itself goes to stdout only; its id goes to stderr so it can be noted without the key.
func (c cli) kekCreate() error {
	k, err := crypto.GenerateKEK()
	if err != nil {
		return err
	}
	fmt.Fprintln(c.out, k.Base64())
	fmt.Fprintln(c.errOut, "key id:", k.ID)
	return nil
}

// seedSampleLab implements `netmgmt seed sample-lab`: it loads the fictional sample lab and can be repeated safely. It refuses to
// run when the environment is production, because the data is fictional.
func (c cli) seedSampleLab() error {
	return withDB(func(ctx context.Context, cfg config.Config, pool *pgxpool.Pool) error {
		if cfg.Environment == "production" {
			return errors.New("the sample lab is fictional data; it is not loaded in production")
		}
		res, err := seed.SampleLab(ctx, inventory.New(pool, nil))
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(c.out, "sample lab: %d devices, %d links, %d zones, %d locations, %d subnets added; %d devices already present\n", res.Nodes, res.Links, res.Zones, res.Locations, res.Subnets, res.Skipped)
		return err
	})
}

// setupToken implements `netmgmt setup token`: it prints a fresh setup token, or refuses once setup is done.
func (c cli) setupToken() error {
	return withDB(func(ctx context.Context, cfg config.Config, pool *pgxpool.Pool) error {
		logger := log.New(c.errOut, "warn")
		kek, err := loadKEK(cfg, logger)
		if err != nil {
			return err
		}
		tok, err := identity.New(pool, kek, logger, nil).RotateSetupToken(ctx)
		if errors.Is(err, identity.ErrSetupCompleted) {
			return errors.New("Setup already completed")
		}
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(c.out, tok)
		return err
	})
}

// rotateKEK implements `netmgmt vault rotate-kek --old <file> --new <file>`: every sealed secret is re-wrapped from the old key to
// the new one. It can be stopped and run again. Afterwards point NETMGMT_KEK_FILE at the new file and restart.
func (c cli) rotateKEK(args []string) error {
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
		return usageError{"usage: netmgmt vault rotate-kek --old <key file> --new <key file>"}
	}
	oldKEK, err := crypto.LoadKEKFile(oldPath)
	if err != nil {
		return err
	}
	newKEK, err := crypto.LoadKEKFile(newPath)
	if err != nil {
		return err
	}
	return withDB(func(ctx context.Context, _ config.Config, pool *pgxpool.Pool) error {
		n, err := vault.New(pool, newKEK, nil, nil).RotateKEK(ctx, oldKEK, newKEK, nil)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(c.out, "re-wrapped %d secrets from key %s to key %s; now set NETMGMT_KEK_FILE to the new file and restart\n", n, oldKEK.ID, newKEK.ID)
		return err
	})
}
