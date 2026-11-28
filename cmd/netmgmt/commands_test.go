package main

import (
	"bytes"
	"context"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jooservices/network-management/internal/platform/db/dbtest"
	"github.com/jooservices/network-management/internal/platform/icmp"
)

func run(t *testing.T, args ...string) (code int, out, errOut string) {
	t.Helper()
	var o, e bytes.Buffer
	code = cli{out: &o, errOut: &e}.execute(args)
	return code, o.String(), e.String()
}

// useOwnSchema points NETMGMT_DATABASE_URL at a fresh, empty schema of the test database and returns it.
func useOwnSchema(t *testing.T) {
	t.Helper()
	pool := dbtest.EmptyPool(t)
	u, err := url.Parse(os.Getenv("NETMGMT_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", pool.Config().ConnConfig.RuntimeParams["search_path"])
	u.RawQuery = q.Encode()
	t.Setenv("NETMGMT_DATABASE_URL", u.String())
	t.Setenv("NETMGMT_CONFIG", "")
	t.Setenv("NETMGMT_ENV", "local")
	t.Setenv("NETMGMT_KEK_FILE", filepath.Join(t.TempDir(), "kek"))
}

func TestVersionPrintsTheBuildIdentity(t *testing.T) {
	for _, arg := range []string{"version", "--version"} {
		code, out, _ := run(t, arg)
		if code != 0 || !strings.HasPrefix(out, "netmgmt ") || !strings.Contains(out, "commit") {
			t.Errorf("%s: code %d out %q", arg, code, out)
		}
	}
}

func TestAnUnknownCommandIsAUsageError(t *testing.T) {
	code, _, errOut := run(t, "bogus")
	if code != exitUsage || !strings.Contains(errOut, "migrate") || !strings.Contains(errOut, "serve") {
		t.Fatalf("code %d, stderr %q", code, errOut)
	}
}

func TestAGroupNeedsAKnownSubcommand(t *testing.T) {
	for _, args := range [][]string{{"migrate"}, {"migrate", "sideways"}, {"seed"}, {"vault", "rotate-kek"}, {"setup", "nothing"}} {
		if code, _, errOut := run(t, args...); code != exitUsage || errOut == "" {
			t.Errorf("%v: code %d stderr %q", args, code, errOut)
		}
	}
}

func TestKEKCreateWritesTheKeyToStdoutAndItsIDToStderr(t *testing.T) {
	code, out, errOut := run(t, "kek", "create")
	if code != 0 || strings.TrimSpace(out) == "" || !strings.HasPrefix(errOut, "key id: ") {
		t.Fatalf("code %d out %q err %q", code, out, errOut)
	}
	if strings.Contains(errOut, strings.TrimSpace(out)) {
		t.Fatal("the key must never reach stderr")
	}
}

func TestMigrateStatusUpAndDown(t *testing.T) {
	useOwnSchema(t)
	if code, out, _ := run(t, "migrate", "status"); code != 0 || !strings.Contains(out, "pending") || strings.Contains(out, "applied ") {
		t.Fatalf("a new database has only pending migrations: %d %q", code, out)
	}
	code, out, errOut := run(t, "migrate", "up")
	if code != 0 || !strings.HasPrefix(out, "applied ") || strings.HasPrefix(out, "applied 0") {
		t.Fatalf("up: %d %q %q", code, out, errOut)
	}
	if code, out, _ := run(t, "migrate", "up"); code != 0 || out != "applied 0 migration(s)\n" {
		t.Fatalf("up is repeatable: %d %q", code, out)
	}
	if _, out, _ := run(t, "migrate", "status"); strings.Contains(out, "pending") {
		t.Fatalf("everything is applied: %q", out)
	}
	if code, out, _ := run(t, "migrate", "down"); code != 0 || !strings.HasPrefix(out, "rolled back migration ") {
		t.Fatalf("down: %d %q", code, out)
	}
	if _, out, _ := run(t, "migrate", "status"); strings.Count(out, "pending") != 1 {
		t.Fatalf("down undoes exactly one migration: %q", out)
	}
}

func TestMigrateReportsAMissingDatabaseURL(t *testing.T) {
	t.Setenv("NETMGMT_DATABASE_URL", "")
	t.Setenv("NETMGMT_DATABASE_URL_FILE", "")
	t.Setenv("NETMGMT_CONFIG", "")
	if code, _, errOut := run(t, "migrate", "up"); code != 1 || !strings.Contains(errOut, "NETMGMT_DATABASE_URL") {
		t.Fatalf("code %d stderr %q", code, errOut)
	}
}

func TestSeedSampleLabIsRepeatableAndRefusedInProduction(t *testing.T) {
	useOwnSchema(t)
	if code, _, errOut := run(t, "migrate", "up"); code != 0 {
		t.Fatal(errOut)
	}
	code, out, errOut := run(t, "seed", "sample-lab")
	if code != 0 || !strings.HasPrefix(out, "sample lab: ") {
		t.Fatalf("first seed: %d %q %q", code, out, errOut)
	}
	if code, out, _ := run(t, "seed", "sample-lab"); code != 0 || !strings.Contains(out, " added; ") {
		t.Fatalf("second seed: %d %q", code, out)
	}
	t.Setenv("NETMGMT_ENV", "production")
	if code, _, errOut := run(t, "seed", "sample-lab"); code != 1 || !strings.Contains(errOut, "fictional") {
		t.Fatalf("production must be refused: %d %q", code, errOut)
	}
}

func TestSetupTokenIsPrintedOnceAndKeyFilesAreChecked(t *testing.T) {
	useOwnSchema(t)
	if code, _, errOut := run(t, "migrate", "up"); code != 0 {
		t.Fatal(errOut)
	}
	code, out, errOut := run(t, "setup", "token")
	if code != 0 || strings.TrimSpace(out) == "" {
		t.Fatalf("setup token: %d %q %q", code, out, errOut)
	}
	missing := filepath.Join(t.TempDir(), "none")
	if code, _, errOut := run(t, "vault", "rotate-kek", "--old", missing, "--new", missing); code != 1 || errOut == "" {
		t.Fatalf("a missing key file is a failure, not a usage error: %d %q", code, errOut)
	}
}

func runWithEcho(t *testing.T, echo echoFunc, args ...string) (code int, out, errOut string) {
	t.Helper()
	var o, e bytes.Buffer
	code = cli{out: &o, errOut: &e, echo: echo}.execute(args)
	return code, o.String(), e.String()
}

func TestDiagICMPPrintsTheRoundTrip(t *testing.T) {
	var got netip.Addr
	code, out, _ := runWithEcho(t, func(_ context.Context, a netip.Addr, _ time.Duration) (time.Duration, error) {
		got = a
		return 1234 * time.Microsecond, nil
	}, "diag", "icmp", "192.0.2.5")
	if code != 0 || out != "reply from 192.0.2.5: time=1.234 ms\n" || got != netip.MustParseAddr("192.0.2.5") {
		t.Fatalf("code %d out %q addr %v", code, out, got)
	}
}

func TestDiagICMPFailuresExitWithOne(t *testing.T) {
	for name, tc := range map[string]struct {
		err  error
		want string
	}{
		"no reply":      {icmp.ErrTimeout, "no reply from 192.0.2.5"},
		"no capability": {icmp.ErrPermission, "NET_RAW"},
	} {
		code, _, errOut := runWithEcho(t, func(context.Context, netip.Addr, time.Duration) (time.Duration, error) { return 0, tc.err }, "diag", "icmp", "192.0.2.5")
		if code != 1 || !strings.Contains(errOut, tc.want) {
			t.Errorf("%s: code %d stderr %q", name, code, errOut)
		}
	}
}

func TestDiagICMPNeedsOneIPAddress(t *testing.T) {
	for _, args := range [][]string{{"diag", "icmp"}, {"diag", "icmp", "a", "b"}, {"diag", "icmp", "router.lan"}, {"diag", "tcp", "1.2.3.4"}, {"diag"}} {
		if code, _, errOut := runWithEcho(t, nil, args...); code != exitUsage || errOut == "" {
			t.Errorf("%v: code %d stderr %q", args, code, errOut)
		}
	}
}
