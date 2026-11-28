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

func TestDatabaseURLCanComeFromASecretFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "database_url")
	if err := os.WriteFile(path, []byte("postgres://u:p@db/x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := config.Load(func(k string) string {
		if k == "NETMGMT_DATABASE_URL_FILE" {
			return path
		}
		return ""
	})
	if err != nil || c.DatabaseURL.Reveal() != "postgres://u:p@db/x" {
		t.Fatalf("file secret: %v", err)
	}
	if _, err := config.Load(func(k string) string {
		if k == "NETMGMT_DATABASE_URL_FILE" {
			return filepath.Join(dir, "missing")
		}
		return ""
	}); err == nil {
		t.Fatal("a missing secret file is an error, not a silent default")
	}
	if c, _ := config.Load(func(k string) string {
		return map[string]string{"NETMGMT_DATABASE_URL": "postgres://direct", "NETMGMT_DATABASE_URL_FILE": path}[k]
	}); c.DatabaseURL.Reveal() != "postgres://direct" {
		t.Fatal("the variable wins over the file")
	}
}

func writeConfig(t *testing.T, body string) func(string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "netmgmt.yaml")
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return env(map[string]string{"NETMGMT_CONFIG": p})
}

func TestAYAMLFileWithCommentsIsRead(t *testing.T) {
	c, err := config.Load(writeConfig(t, `# local settings
http_addr: ":9000"
database_url: postgres://u:pw@h/db
db_max_conns: 4
db_statement_timeout: 5s
shutdown_timeout: 12s
migrate_on_start: false
log_level: warn
environment: develop
metrics_addr: ""
prometheus_url: http://prom:9090
kek_file: /run/secrets/kek
`))
	if err != nil {
		t.Fatal(err)
	}
	if c.HTTPAddr != ":9000" || c.DBMaxConns != 4 || c.DBStatementTimeout != 5*time.Second || c.ShutdownTimeout != 12*time.Second ||
		c.MigrateOnStart || c.LogLevel != "warn" || c.Environment != "develop" || c.MetricsAddr != "" ||
		c.PrometheusURL != "http://prom:9090" || c.KEKFile != "/run/secrets/kek" || c.DatabaseURL.Reveal() != "postgres://u:pw@h/db" {
		t.Fatalf("file values lost: %+v", c)
	}
}

func TestAnEmptyFileMeansDefaults(t *testing.T) {
	c, err := config.Load(writeConfig(t, ""))
	if err != nil || c.HTTPAddr != ":8080" {
		t.Fatalf("empty file: %+v %v", c, err)
	}
}

func TestAMistypedKeyInTheFileIsRefused(t *testing.T) {
	if _, err := config.Load(writeConfig(t, "http_adress: \":9000\"\n")); err == nil {
		t.Fatal("an unknown key is a typo and must not be ignored")
	}
}

func TestInvalidFileValuesAreRefused(t *testing.T) {
	for name, body := range map[string]string{
		"not yaml":          "http_addr: [unclosed\n",
		"wrong type":        "migrate_on_start: perhaps\n",
		"bad shutdown":      "shutdown_timeout: soon\n",
		"bad statement":     "db_statement_timeout: later\n",
		"no connections":    "db_max_conns: 0\n",
		"negative timeout":  "db_statement_timeout: -1s\n",
		"empty http addr":   "http_addr: \"\"\n",
		"unknown log level": "log_level: loud\n",
	} {
		if _, err := config.Load(writeConfig(t, body)); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

func TestDatabasePoolSettingsComeFromTheEnvironment(t *testing.T) {
	c, err := config.Load(env(map[string]string{"NETMGMT_DB_MAX_CONNS": "7", "NETMGMT_DB_STATEMENT_TIMEOUT": "0s", "NETMGMT_METRICS_ADDR": "off"}))
	if err != nil || c.DBMaxConns != 7 || c.DBStatementTimeout != 0 || c.MetricsAddr != "" {
		t.Fatalf("pool settings: %+v %v", c, err)
	}
	for _, m := range []map[string]string{
		{"NETMGMT_DB_MAX_CONNS": "many"}, {"NETMGMT_DB_MAX_CONNS": "0"}, {"NETMGMT_DB_STATEMENT_TIMEOUT": "eventually"}, {"NETMGMT_DB_STATEMENT_TIMEOUT": "-2s"},
	} {
		if _, err := config.Load(env(m)); err == nil {
			t.Errorf("%v: expected an error", m)
		}
	}
}

func TestDefaultsCarryThePoolLimits(t *testing.T) {
	c := config.Defaults()
	if c.DBMaxConns != 10 || c.DBStatementTimeout != 60*time.Second {
		t.Fatalf("pool defaults: %+v", c)
	}
}
