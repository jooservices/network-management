package main

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jooservices/network-management/internal/platform/config"
)

func quiet() *slog.Logger { return slog.New(slog.NewJSONHandler(io.Discard, nil)) }

func TestALocalMachineCreatesItsKEKFileOnce(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "kek")
	cfg := config.Config{Environment: "local", KEKFile: path}
	first, err := loadKEK(cfg, quiet())
	if err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("the key file must exist and be private: %v %v", info, err)
	}
	again, err := loadKEK(cfg, quiet())
	if err != nil || again.ID != first.ID {
		t.Fatalf("the second start must load the same key: %v", err)
	}
}

func TestTheDefaultLocalKEKPathIsUnderTmp(t *testing.T) {
	t.Chdir(t.TempDir())
	if _, err := loadKEK(config.Config{Environment: "local"}, quiet()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(".tmp", "netmgmt.kek")); err != nil {
		t.Fatalf("default path: %v", err)
	}
}

func TestOutsideLocalAMissingKEKIsAnErrorNotANewKey(t *testing.T) {
	if _, err := loadKEK(config.Config{Environment: "production"}, quiet()); err == nil || !strings.Contains(err.Error(), "NETMGMT_KEK_FILE") {
		t.Fatalf("no path: %v", err)
	}
	missing := filepath.Join(t.TempDir(), "kek")
	if _, err := loadKEK(config.Config{Environment: "develop", KEKFile: missing}, quiet()); err == nil {
		t.Fatal("a missing file must not be replaced by a new key: every sealed secret would become unreadable")
	}
	if _, err := os.Stat(missing); err == nil {
		t.Fatal("no file may be created")
	}
}

func TestTheLabObserverKnowsTheSimulatedHosts(t *testing.T) {
	if labObserver() == nil {
		t.Fatal("the lab observer is required for NETMGMT_STATUS_PROBER=lab")
	}
}
