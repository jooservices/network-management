// Package config reads the service configuration from an optional YAML file and from environment variables.
// The environment wins over the file. Every variable starts with NETMGMT_. A JSON file is valid YAML, so it works too.
package config

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"

	"go.yaml.in/yaml/v3"

	"github.com/jooservices/network-management/internal/platform/secret"
)

// Config is the whole configuration of the service.
type Config struct {
	HTTPAddr           string        // NETMGMT_HTTP_ADDR, default ":8080"
	DatabaseURL        secret.Secret // NETMGMT_DATABASE_URL (required to start the server)
	DBMaxConns         int32         // NETMGMT_DB_MAX_CONNS, default 10
	DBStatementTimeout time.Duration // NETMGMT_DB_STATEMENT_TIMEOUT, default 60s; 0 turns the limit off
	LogLevel           string        // NETMGMT_LOG_LEVEL: debug, info, warn, error (default info)
	ShutdownTimeout    time.Duration // NETMGMT_SHUTDOWN_TIMEOUT, default 30s
	MigrateOnStart     bool          // NETMGMT_MIGRATE_ON_START, default true
	PrometheusURL      string        // NETMGMT_PROMETHEUS_URL, optional
	Environment        string        // NETMGMT_ENV: local, develop, production (default local)
	KEKFile            string        // NETMGMT_KEK_FILE: path of the vault key file (created on first start when ENV is local)
	MetricsAddr        string        // NETMGMT_METRICS_ADDR: internal listener for /metrics, default ":9464"; empty turns it off
}

// fileConfig is the YAML file. A field that is absent keeps its default; a key that is not listed here is an error.
type fileConfig struct {
	HTTPAddr           *string `yaml:"http_addr"`
	DatabaseURL        *string `yaml:"database_url"`
	DBMaxConns         *int32  `yaml:"db_max_conns"`
	DBStatementTimeout *string `yaml:"db_statement_timeout"`
	LogLevel           *string `yaml:"log_level"`
	ShutdownTimeout    *string `yaml:"shutdown_timeout"`
	MigrateOnStart     *bool   `yaml:"migrate_on_start"`
	PrometheusURL      *string `yaml:"prometheus_url"`
	Environment        *string `yaml:"environment"`
	KEKFile            *string `yaml:"kek_file"`
	MetricsAddr        *string `yaml:"metrics_addr"`
}

// Defaults returns the configuration used when nothing is set.
func Defaults() Config {
	return Config{
		HTTPAddr: ":8080", DBMaxConns: 10, DBStatementTimeout: 60 * time.Second, LogLevel: "info",
		ShutdownTimeout: 30 * time.Second, MigrateOnStart: true, Environment: "local", MetricsAddr: ":9464",
	}
}

// Load reads the file named by NETMGMT_CONFIG (when set), then applies the environment given by getenv, then validates.
func Load(getenv func(string) string) (Config, error) {
	c := Defaults()
	if path := getenv("NETMGMT_CONFIG"); path != "" {
		if err := applyFile(&c, path); err != nil {
			return c, err
		}
	}
	if err := applyEnv(&c, getenv); err != nil {
		return c, err
	}
	return c, c.Validate()
}

func applyFile(c *Config, path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read config file: %w", err)
	}
	var f fileConfig
	dec := yaml.NewDecoder(bytes.NewReader(b))
	dec.KnownFields(true)
	if err := dec.Decode(&f); err != nil && !errors.Is(err, io.EOF) { // an empty file means "all defaults"
		return fmt.Errorf("parse config file %s: %w", path, err)
	}
	setString(&c.HTTPAddr, f.HTTPAddr)
	setString(&c.LogLevel, f.LogLevel)
	setString(&c.PrometheusURL, f.PrometheusURL)
	setString(&c.Environment, f.Environment)
	setString(&c.KEKFile, f.KEKFile)
	setString(&c.MetricsAddr, f.MetricsAddr)
	if f.DatabaseURL != nil {
		c.DatabaseURL = secret.New(*f.DatabaseURL)
	}
	if f.DBMaxConns != nil {
		c.DBMaxConns = *f.DBMaxConns
	}
	if f.MigrateOnStart != nil {
		c.MigrateOnStart = *f.MigrateOnStart
	}
	return fileDurations(c, f)
}

func fileDurations(c *Config, f fileConfig) error {
	for _, d := range []struct {
		key string
		in  *string
		out *time.Duration
	}{
		{"shutdown_timeout", f.ShutdownTimeout, &c.ShutdownTimeout},
		{"db_statement_timeout", f.DBStatementTimeout, &c.DBStatementTimeout},
	} {
		if d.in == nil {
			continue
		}
		v, err := time.ParseDuration(*d.in)
		if err != nil {
			return fmt.Errorf("config file %s: %w", d.key, err)
		}
		*d.out = v
	}
	return nil
}

func setString(dst *string, src *string) {
	if src != nil {
		*dst = *src
	}
}

func applyEnv(c *Config, getenv func(string) string) error {
	if v, ok := lookup(getenv, "NETMGMT_METRICS_ADDR"); ok {
		c.MetricsAddr = v
	}
	for name, dst := range map[string]*string{
		"NETMGMT_HTTP_ADDR": &c.HTTPAddr, "NETMGMT_PROMETHEUS_URL": &c.PrometheusURL,
		"NETMGMT_ENV": &c.Environment, "NETMGMT_KEK_FILE": &c.KEKFile,
	} {
		if v := getenv(name); v != "" {
			*dst = v
		}
	}
	if v := getenv("NETMGMT_LOG_LEVEL"); v != "" {
		c.LogLevel = strings.ToLower(v)
	}
	if err := envDatabaseURL(c, getenv); err != nil {
		return err
	}
	return envNumbers(c, getenv)
}

func envDatabaseURL(c *Config, getenv func(string) string) error {
	if v := getenv("NETMGMT_DATABASE_URL"); v != "" {
		c.DatabaseURL = secret.New(v)
		return nil
	}
	if path := getenv("NETMGMT_DATABASE_URL_FILE"); path != "" { // a Docker or Kubernetes secret mounted as a file
		b, err := os.ReadFile(path)
		if err != nil {
			return fmt.Errorf("NETMGMT_DATABASE_URL_FILE: %w", err)
		}
		c.DatabaseURL = secret.New(strings.TrimSpace(string(b)))
	}
	return nil
}

func envNumbers(c *Config, getenv func(string) string) error {
	for name, dst := range map[string]*time.Duration{
		"NETMGMT_SHUTDOWN_TIMEOUT": &c.ShutdownTimeout, "NETMGMT_DB_STATEMENT_TIMEOUT": &c.DBStatementTimeout,
	} {
		if v := getenv(name); v != "" {
			d, err := time.ParseDuration(v)
			if err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			*dst = d
		}
	}
	if v := getenv("NETMGMT_DB_MAX_CONNS"); v != "" {
		n, err := strconv.ParseInt(v, 10, 32)
		if err != nil {
			return fmt.Errorf("NETMGMT_DB_MAX_CONNS: %w", err)
		}
		c.DBMaxConns = int32(n)
	}
	if v := getenv("NETMGMT_MIGRATE_ON_START"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			return fmt.Errorf("NETMGMT_MIGRATE_ON_START: %w", err)
		}
		c.MigrateOnStart = b
	}
	return nil
}

// Validate checks values that would make the service misbehave.
func (c Config) Validate() error {
	switch c.LogLevel {
	case "debug", "info", "warn", "error":
	default:
		return fmt.Errorf("log level %q is not one of debug, info, warn, error", c.LogLevel)
	}
	if c.ShutdownTimeout <= 0 {
		return fmt.Errorf("shutdown timeout must be positive, got %s", c.ShutdownTimeout)
	}
	if c.DBMaxConns < 1 {
		return fmt.Errorf("database max connections must be at least 1, got %d", c.DBMaxConns)
	}
	if c.DBStatementTimeout < 0 {
		return fmt.Errorf("database statement timeout must not be negative, got %s", c.DBStatementTimeout)
	}
	if c.HTTPAddr == "" {
		return fmt.Errorf("http address must not be empty")
	}
	return nil
}

// lookup is getenv for a variable whose empty value means something (turning a listener off). getenv cannot tell unset from empty,
// so "off" is the literal value for an empty address.
func lookup(getenv func(string) string, name string) (string, bool) {
	v := getenv(name)
	if v == "" {
		return "", false
	}
	if v == "off" {
		return "", true
	}
	return v, true
}
