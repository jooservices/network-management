package hypervisor

import (
	"context"
	"errors"
	"strings"
	"sync"
)

// Lab is the simulated hypervisor: endpoint "lab://<name>" returns the VMs set with SetLab (or the sample lab's six by default).
// It lets the whole sync run offline, in tests and in the develop environment.
var (
	labMu  sync.Mutex
	labVMs = map[string][]VM{}
	labErr = map[string]error{}
)

// SetLab replaces the VMs a lab endpoint reports (nil restores the defaults).
func SetLab(endpoint string, vms []VM) {
	labMu.Lock()
	defer labMu.Unlock()
	if vms == nil {
		delete(labVMs, endpoint)
		return
	}
	labVMs[endpoint] = vms
}

// FailLab makes a lab endpoint fail with err (nil clears it).
func FailLab(endpoint string, err error) {
	labMu.Lock()
	defer labMu.Unlock()
	if err == nil {
		delete(labErr, endpoint)
		return
	}
	labErr[endpoint] = err
}

// DefaultLabVMs are the six VMs of the sample lab's ESXi host.
func DefaultLabVMs() []VM {
	mk := func(id, name, ip, os, power string) VM {
		return VM{ExternalID: id, Name: name, Power: power, IPs: []string{ip}, Platform: os, CPUs: 2, MemoryMB: 4096}
	}
	return []VM{
		mk("vm-101", "sim-vm-db-01", "10.99.10.21", "Ubuntu 24.04", "on"), mk("vm-102", "sim-vm-db-02", "10.99.10.22", "Ubuntu 24.04", "on"),
		mk("vm-103", "sim-vm-monitor-01", "10.99.10.23", "Ubuntu 24.04", "on"), mk("vm-104", "sim-vm-web-01", "10.99.10.24", "Ubuntu 24.04", "on"),
		mk("vm-105", "sim-vm-app-01", "10.99.10.25", "Ubuntu 24.04", "on"), mk("vm-106", "sim-vm-old-01", "10.99.10.26", "Ubuntu 22.04", "off"),
	}
}

type labConnector struct{ endpoint string }

func newLab(cfg Config) (Connector, error) {
	if !strings.HasPrefix(cfg.Endpoint, "lab://") {
		return nil, errors.New("a lab endpoint looks like lab://esxi-01")
	}
	return labConnector{endpoint: cfg.Endpoint}, nil
}

func (l labConnector) vms() ([]VM, error) {
	labMu.Lock()
	defer labMu.Unlock()
	if err := labErr[l.endpoint]; err != nil {
		return nil, err
	}
	if strings.HasPrefix(l.endpoint, "lab://down") { // a ready-made unreachable system for end-to-end tests
		return nil, errors.New("connection refused")
	}
	if v, ok := labVMs[l.endpoint]; ok {
		return append([]VM(nil), v...), nil
	}
	return DefaultLabVMs(), nil
}

func (l labConnector) Test(context.Context) (TestResult, error) {
	v, err := l.vms()
	if err != nil {
		return TestResult{}, err
	}
	return TestResult{Version: "lab 1.0", HostName: strings.TrimPrefix(l.endpoint, "lab://"), VMCount: len(v), MissingPermissions: []string{}}, nil
}

func (l labConnector) Inventory(context.Context) (*Inventory, error) {
	v, err := l.vms()
	if err != nil {
		return nil, err
	}
	return &Inventory{HostName: strings.TrimPrefix(l.endpoint, "lab://"), VMs: v, Datastores: []Datastore{{Name: "datastore1", CapacityGB: 2000}}, Networks: []Network{{Name: "VM Network"}}}, nil
}

func (labConnector) Capabilities() Capabilities { return Capabilities{} }

// EnableLab makes the simulated "lab" connector type available. Production builds do not call it, so the type is neither
// offered in the API's type list nor accepted when a connection is tested or saved.
func EnableLab() { Register("lab", newLab) }
