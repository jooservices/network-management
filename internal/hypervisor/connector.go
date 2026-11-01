// Package hypervisor connects to the systems that run virtual machines (ESXi, vCenter, TrueNAS, Synology, VirtualBox), reads
// what they run, and keeps those VMs in the inventory up to date. Connectors only read; they never change a hypervisor.
package hypervisor

import (
	"context"
	"fmt"
	"sort"
	"sync"

	"github.com/jooservices/network-management/internal/platform/secret"
)

// Config is what a connector needs to reach its system.
type Config struct {
	Type     string
	Endpoint string
	TLSMode  string // verify, pin or skip
	TLSPin   string
	Secret   secret.Secret // the credential read through the vault broker; empty when the connection has none
}

// VM is one virtual machine as the hypervisor reports it.
type VM struct {
	ExternalID string
	Name       string
	Power      string // on, off or suspended
	IPs        []string
	MACs       []string
	Platform   string // guest operating system when known
	CPUs       int
	MemoryMB   int
}

// Datastore and Network complete the picture for the topology.
type Datastore struct {
	Name       string
	CapacityGB int
}
type Network struct{ Name string }

// Inventory is everything one read returns.
type Inventory struct {
	HostName   string
	VMs        []VM
	Datastores []Datastore
	Networks   []Network
}

// TestResult is what "Test connection" shows.
type TestResult struct {
	Version            string   `json:"version"`
	HostName           string   `json:"host_name"`
	VMCount            int      `json:"vm_count"`
	MissingPermissions []string `json:"missing_permissions"`
}

// Capabilities says what a connector can do.
type Capabilities struct {
	Metrics bool `json:"metrics"`
}

// Connector is the read-only contract every hypervisor type implements.
type Connector interface {
	Test(ctx context.Context) (TestResult, error)
	Inventory(ctx context.Context) (*Inventory, error)
	Capabilities() Capabilities
}

// Factory builds a connector from a configuration.
type Factory func(cfg Config) (Connector, error)

var (
	regMu    sync.RWMutex
	registry = map[string]Factory{}
)

// Register adds a connector type. Each connector lives in its own package and registers itself from main.
func Register(typ string, f Factory) {
	regMu.Lock()
	defer regMu.Unlock()
	registry[typ] = f
}

// Types lists the registered connector types.
func Types() []string {
	regMu.RLock()
	defer regMu.RUnlock()
	out := make([]string, 0, len(registry))
	for k := range registry {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func build(cfg Config) (Connector, error) {
	regMu.RLock()
	f, ok := registry[cfg.Type]
	regMu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("connector type %q is not available in this build", cfg.Type)
	}
	return f(cfg)
}
