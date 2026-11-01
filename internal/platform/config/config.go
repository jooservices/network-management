// Package config reads the service configuration from an optional JSON file and from environment variables.
// The environment wins over the file. Every variable starts with NETMGMT_.
package config

import (
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/jooservices/network-management/internal/platform/secret"
)

// Config is the whole configuration of the service.
type Config struct {
	HTTPAddr        string        // NETMGMT_HTTP_ADDR, default ":8080"
	DatabaseURL     secret.Secret // NETMGMT_DATABASE_URL (required to start the server)
	LogLevel        string        // NETMGMT_LOG_LEVEL: debug, info, warn, error (default info)
	ShutdownTimeout time.Duration // NETMGMT_SHUTDOWN_TIMEOUT, default 30s
	MigrateOnStart  bool          // NETMGMT_MIGRATE_ON_START, default true
	PrometheusURL   string        // NETMGMT_PROMETHEUS_URL, optional
	Environment     string        // NETMGMT_ENV: local, develop, production (default local)
	KEKFile         string        // NETMGMT_KEK_FILE: path of the vault key file (created on first start when ENV is local)
	MetricsAddr     string        // NETMGMT_METRICS_ADDR: internal listener for /metrics, default ":9464"; empty turns it off
}

type fileConfig struct {
	HTTPAddr        *string `json:"http_addr"`
	DatabaseURL     *string `json:"database_url"`
	LogLevel        *string `json:"log_level"`
	ShutdownTimeout *string `json:"shutdown_timeout"`
	MigrateOnStart  *bool   `json:"migrate_on_start"`
	PrometheusURL   *string `json:"prometheus_url"`
	Environment     *string `json:"environment"`
	KEKFile         *string `json:"kek_file"`
	MetricsAddr     *string `json:"metrics_addr"`
}

// Defaults returns the configuration used when nothing is set.
func Defaults() Config {
	return Config{HTTPAddr: ":8080", LogLevel: "info", ShutdownTimeout: 30 * time.Second, MigrateOnStart: true, Environment: "local", MetricsAddr: ":9464"}
}

// Load reads the file named by NETMGMT_CONFIG (when set), then applies the environment given by getenv.
func Load(getenv func(string) string) (Config, error) {
	c := Defaults()
	if path := getenv("NETMGMT_CONFIG"); path != "" {
		b, err := os.ReadFile(path)
		if err != nil {
			return c, fmt.Errorf("read config file: %w", err)
		}
		var f fileConfig
		if err := json.Unmarshal(b, &f); err != nil {
			return c, fmt.Errorf("parse config file %s: %w", path, err)
		}
		if f.HTTPAddr != nil {
			c.HTTPAddr = *f.HTTPAddr
		}
		if f.DatabaseURL != nil {
			c.DatabaseURL = secret.New(*f.DatabaseURL)
		}
		if f.LogLevel != nil {
			c.LogLevel = *f.LogLevel
		}
		if f.ShutdownTimeout != nil {
			d, err := time.ParseDuration(*f.ShutdownTimeout)
			if err != nil {
				return c, fmt.Errorf("config file shutdown_timeout: %w", err)
			}
			c.ShutdownTimeout = d
		}
		if f.MigrateOnStart != nil {
			c.MigrateOnStart = *f.MigrateOnStart
		}
		if f.PrometheusURL != nil {
			c.PrometheusURL = *f.PrometheusURL
		}
		if f.Environment != nil {
			c.Environment = *f.Environment
		}
		if f.KEKFile != nil {
			c.KEKFile = *f.KEKFile
		}
		if f.MetricsAddr != nil {
			c.MetricsAddr = *f.MetricsAddr
		}
	}
	if v, ok := lookup(getenv, "NETMGMT_METRICS_ADDR"); ok {
		c.MetricsAddr = v
	}
	if v := getenv("NETMGMT_HTTP_ADDR"); v != "" {
		c.HTTPAddr = v
	}
	if v := getenv("NETMGMT_DATABASE_URL"); v != "" {
		c.DatabaseURL = secret.New(v)
	} else if path := getenv("NETMGMT_DATABASE_URL_FILE"); path != "" { // a Docker or Kubernetes secret mounted as a file
		b, err := os.ReadFile(path)
		if err != nil {
			return c, fmt.Errorf("NETMGMT_DATABASE_URL_FILE: %w", err)
		}
		c.DatabaseURL = secret.New(strings.TrimSpace(string(b)))
	}
	if v := getenv("NETMGMT_LOG_LEVEL"); v != "" {
		c.LogLevel = strings.ToLower(v)
	}
	if v := getenv("NETMGMT_SHUTDOWN_TIMEOUT"); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil {
			return c, fmt.Errorf("NETMGMT_SHUTDOWN_TIMEOUT: %w", err)
		}
		c.ShutdownTimeout = d
	}
	if v := getenv("NETMGMT_MIGRATE_ON_START"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			return c, fmt.Errorf("NETMGMT_MIGRATE_ON_START: %w", err)
		}
		c.MigrateOnStart = b
	}
	if v := getenv("NETMGMT_PROMETHEUS_URL"); v != "" {
		c.PrometheusURL = v
	}
	if v := getenv("NETMGMT_ENV"); v != "" {
		c.Environment = v
	}
	if v := getenv("NETMGMT_KEK_FILE"); v != "" {
		c.KEKFile = v
	}
	return c, c.Validate()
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
