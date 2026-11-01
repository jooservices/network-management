package config_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jooservices/network-management/internal/platform/config"
)

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestDefaults(t *testing.T) {
	c, err := config.Load(env(nil))
	if err != nil {
		t.Fatal(err)
	}
	if c.HTTPAddr != ":8080" || c.ShutdownTimeout != 30*time.Second || !c.MigrateOnStart || c.LogLevel != "info" {
		t.Fatalf("unexpected defaults: %+v", c)
	}
}

func TestEnvironmentWinsOverFile(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "c.json")
	_ = os.WriteFile(p, []byte(`{"http_addr":":9000","log_level":"debug","migrate_on_start":false,"shutdown_timeout":"5s"}`), 0o600)
	c, err := config.Load(env(map[string]string{"NETMGMT_CONFIG": p, "NETMGMT_HTTP_ADDR": ":9100", "NETMGMT_DATABASE_URL": "postgres://u:pw@h/db"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.HTTPAddr != ":9100" || c.LogLevel != "debug" || c.MigrateOnStart || c.ShutdownTimeout != 5*time.Second {
		t.Fatalf("env must win, file fills the rest: %+v", c)
	}
	if strings.Contains(c.DatabaseURL.String(), "pw") {
		t.Fatal("database url must stay redacted")
	}
}

func TestInvalidValuesAreRefused(t *testing.T) {
	for name, m := range map[string]map[string]string{
		"level":    {"NETMGMT_LOG_LEVEL": "loud"},
		"timeout":  {"NETMGMT_SHUTDOWN_TIMEOUT": "soon"},
		"migrate":  {"NETMGMT_MIGRATE_ON_START": "maybe"},
		"negative": {"NETMGMT_SHUTDOWN_TIMEOUT": "-1s"},
	} {
		if _, err := config.Load(env(m)); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
	if _, err := config.Load(env(map[string]string{"NETMGMT_CONFIG": "/does/not/exist.json"})); err == nil {
		t.Error("missing file must be an error")
	}
}
