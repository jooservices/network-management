package hypervisor

import (
	"context"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apierr"
	"github.com/jooservices/network-management/internal/status"
)

// SyncResult is what one sync did.
type SyncResult struct {
	Status   string `json:"status"`
	VMsSeen  int    `json:"vms_seen"`
	Created  int    `json:"created"`
	Updated  int    `json:"updated"`
	Missing  int    `json:"missing"`
	Duration int    `json:"duration_ms"`
	Error    string `json:"error,omitempty"`
}

// Sync reads a connection's hypervisor once and reconciles its VMs into the inventory. Only one sync per connection runs at a time.
func (s *Service) Sync(ctx context.Context, id, trigger string) (*SyncResult, error) {
	c, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if !c.Enabled {
		return nil, apierr.Conflict("connection_disabled", "The connection is switched off", "Enable it before syncing.")
	}
	s.mu.Lock()
	if s.running[id] {
		s.mu.Unlock()
		return nil, apierr.Conflict("sync_in_progress", "A sync is already running", "Wait for it to finish.")
	}
	s.running[id] = true
	s.mu.Unlock()
	defer func() { s.mu.Lock(); delete(s.running, id); s.mu.Unlock() }()

	start := s.now()
	var syncID int64
	if err := s.pool.QueryRow(ctx, `INSERT INTO hypervisor_syncs (connection_id, started_at, trigger) VALUES ($1::uuid,$2,$3) RETURNING id`, id, start, trigger).Scan(&syncID); err != nil {
		return nil, err
	}
	s.publish(EventSyncStarted, SyncEvent{ConnectionID: id})
	res := &SyncResult{Status: "ok"}
	fail := func(err error) (*SyncResult, error) {
		res.Status, res.Error = "failed", err.Error()
		s.finish(ctx, id, syncID, start, res)
		return res, nil
	}
	cfg, err := s.config(ctx, c.Type, c.Endpoint, c.TLSMode, c.TLSPin, c.CredentialID, "hypervisor-sync")
	if err != nil {
		return fail(err)
	}
	conn, err := build(cfg)
	if err != nil {
		return fail(err)
	}
	rctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	invy, err := conn.Inventory(rctx)
	if err != nil {
		return fail(err)
	}
	if err := s.reconcile(ctx, c, invy, res); err != nil {
		return fail(err)
	}
	s.finish(ctx, id, syncID, start, res)
	return res, nil
}

func (s *Service) finish(ctx context.Context, id string, syncID int64, start time.Time, res *SyncResult) {
	end := s.now()
	res.Duration = int(end.Sub(start) / time.Millisecond)
	_, _ = s.pool.Exec(ctx, `UPDATE hypervisor_syncs SET finished_at=$2, status=$3, vms_seen=$4, created=$5, updated=$6, missing=$7, error=$8 WHERE id=$1`,
		syncID, end, res.Status, res.VMsSeen, res.Created, res.Updated, res.Missing, res.Error)
	_, _ = s.pool.Exec(ctx, `UPDATE hypervisor_connections SET last_sync_at=$2, last_status=$3, last_duration_ms=$4, last_vm_count=$5, last_error=$6 WHERE id::text=$1`,
		id, end, res.Status, res.Duration, res.VMsSeen, res.Error)
	s.publish(EventSyncFinished, SyncEvent{ConnectionID: id, Status: res.Status, VMs: res.VMsSeen})
}

var vmStates = map[string]string{"on": "running", "off": "powered-off", "suspended": "suspended"}

func (s *Service) reconcile(ctx context.Context, c *Connection, invy *Inventory, res *SyncResult) error {
	p := syncPrincipal()
	zone := ""
	if c.HostNodeID != nil {
		if h, err := s.inv.Get(ctx, p, *c.HostNodeID); err == nil {
			zone = h.Zone
		}
	}
	if zone == "" {
		zs, err := s.inv.Zones(ctx)
		if err != nil || len(zs) == 0 {
			return err
		}
		zone = zs[0].Name
	}
	type mapping struct{ node, power string }
	known := map[string]mapping{}
	rows, err := s.pool.Query(ctx, `SELECT external_id, node_id::text, power FROM hypervisor_vms WHERE connection_id::text=$1`, c.ID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var ext string
		var m mapping
		if rows.Scan(&ext, &m.node, &m.power) == nil {
			known[ext] = m
		}
	}
	rows.Close()
	now := s.now()
	seen := map[string]bool{}
	for _, vm := range invy.VMs {
		res.VMsSeen++
		seen[vm.ExternalID] = true
		state := vmStates[vm.Power]
		m, ok := known[vm.ExternalID]
		if !ok {
			nodeID, created, err := s.adoptOrCreate(ctx, p, c, zone, vm, state)
			if err != nil {
				return err
			}
			if created {
				res.Created++
			} else {
				res.Updated++
			}
			m = mapping{node: nodeID}
			if _, err := s.pool.Exec(ctx, `INSERT INTO hypervisor_vms (connection_id, external_id, node_id, name, power, first_seen_at, last_seen_at) VALUES ($1::uuid,$2,$3::uuid,$4,$5,$6,$6)
				ON CONFLICT (connection_id, external_id) DO UPDATE SET node_id=EXCLUDED.node_id, name=EXCLUDED.name, power=EXCLUDED.power, last_seen_at=EXCLUDED.last_seen_at, missing_since=NULL`,
				c.ID, vm.ExternalID, nodeID, vm.Name, vm.Power, now); err != nil {
				return err
			}
			s.announcePower(m.node, "", vm.Power)
			continue
		}
		node, err := s.inv.Get(ctx, p, m.node)
		if err != nil {
			// the node was deleted by a person: forget the mapping, the next sync adopts or creates again
			_, _ = s.pool.Exec(ctx, `DELETE FROM hypervisor_vms WHERE connection_id::text=$1 AND external_id=$2`, c.ID, vm.ExternalID)
			continue
		}
		in := inventory.NodeInput{}
		changed := false
		if state != "" && node.VMState != state {
			in.VMState, changed = &state, true
		}
		if len(vm.IPs) > 0 && !sameIPs(node, vm.IPs) {
			ips := vm.IPs
			in.IPs, changed = &ips, true
		}
		if vm.Platform != "" && node.Platform != vm.Platform {
			pl := vm.Platform
			in.Platform, changed = &pl, true
		}
		if c.HostNodeID != nil && (node.HostID == nil || *node.HostID != *c.HostNodeID) {
			in.HostID, changed = c.HostNodeID, true
		}
		if node.Archived {
			if _, err := s.inv.Restore(ctx, p, node.ID, node.Version); err == nil {
				changed = true
				if n2, err := s.inv.Get(ctx, p, node.ID); err == nil {
					node = n2
				}
			}
		}
		if changed {
			if _, err := s.inv.Update(ctx, p, node.ID, in, 0, inventory.SourceHypervisor); err != nil {
				return err
			}
			res.Updated++
		}
		if _, err := s.pool.Exec(ctx, `UPDATE hypervisor_vms SET name=$3, power=$4, last_seen_at=$5, missing_since=NULL WHERE connection_id::text=$1 AND external_id=$2`, c.ID, vm.ExternalID, vm.Name, vm.Power, now); err != nil {
			return err
		}
		s.announcePower(node.ID, m.power, vm.Power)
	}
	// VMs that disappeared are marked missing, never deleted
	for ext, m := range known {
		if seen[ext] {
			continue
		}
		var already bool
		if err := s.pool.QueryRow(ctx, `SELECT missing_since IS NOT NULL FROM hypervisor_vms WHERE connection_id::text=$1 AND external_id=$2`, c.ID, ext).Scan(&already); err != nil {
			continue
		}
		res.Missing++
		if already {
			continue
		}
		missing := "missing"
		if _, err := s.inv.Update(ctx, p, m.node, inventory.NodeInput{VMState: &missing}, 0, inventory.SourceHypervisor); err != nil {
			return err
		}
		if _, err := s.pool.Exec(ctx, `UPDATE hypervisor_vms SET missing_since=$3 WHERE connection_id::text=$1 AND external_id=$2`, c.ID, ext, now); err != nil {
			return err
		}
	}
	return nil
}

func sameIPs(n *inventory.Node, want []string) bool {
	if len(n.IPs) != len(want) {
		return false
	}
	have := map[string]bool{}
	for _, i := range n.IPs {
		have[i.IP] = true
	}
	for _, w := range want {
		if !have[w] {
			return false
		}
	}
	return true
}

func (s *Service) announcePower(nodeID, before, after string) {
	if after != "" && after != before {
		s.publish(status.EventPowerChanged, status.PowerChanged{NodeID: nodeID, Power: after})
	}
}

// adoptOrCreate matches a new VM to an existing device (same address, then same name in the zone) so nothing is duplicated, or
// creates it.
func (s *Service) adoptOrCreate(ctx context.Context, p *identity.Principal, c *Connection, zone string, vm VM, state string) (string, bool, error) {
	var nodeID string
	for _, ip := range vm.IPs {
		err := s.pool.QueryRow(ctx, `SELECT n.id::text FROM node_ips i JOIN nodes n ON n.id=i.node_id
			WHERE host(i.ip)=$1 AND n.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM hypervisor_vms v WHERE v.node_id=n.id) LIMIT 1`, ip).Scan(&nodeID)
		if err == nil {
			break
		}
		if err != pgx.ErrNoRows {
			return "", false, err
		}
	}
	if nodeID == "" {
		err := s.pool.QueryRow(ctx, `SELECT n.id::text FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE lower(n.name)=lower($1) AND z.name=$2 AND n.archived_at IS NULL
			AND NOT EXISTS (SELECT 1 FROM hypervisor_vms v WHERE v.node_id=n.id) LIMIT 1`, vm.Name, zone).Scan(&nodeID)
		if err != nil && err != pgx.ErrNoRows {
			return "", false, err
		}
	}
	if nodeID != "" {
		in := inventory.NodeInput{HostID: c.HostNodeID}
		if state != "" {
			in.VMState = &state
		}
		if _, err := s.inv.Update(ctx, p, nodeID, in, 0, inventory.SourceHypervisor); err != nil {
			return "", false, err
		}
		return nodeID, false, nil
	}
	typ := "vm"
	name := vm.Name
	in := inventory.NodeInput{Name: &name, Type: &typ, Zone: &zone, HostID: c.HostNodeID}
	if vm.Platform != "" {
		in.Platform = &vm.Platform
	}
	if len(vm.IPs) > 0 {
		in.IPs = &vm.IPs
	}
	if state != "" {
		in.VMState = &state
	}
	if len(vm.MACs) > 0 {
		ifs := make([]inventory.InterfaceIn, 0, len(vm.MACs))
		for i, m := range vm.MACs {
			ifs = append(ifs, inventory.InterfaceIn{Name: "nic" + strconv.Itoa(i), MAC: m, Up: true})
		}
		in.Interfaces = &ifs
	}
	n, err := s.inv.Create(ctx, p, in, inventory.SourceHypervisor)
	if err != nil {
		return "", false, err
	}
	return n.ID, true, nil
}

// Run syncs every enabled connection when its interval has passed, until ctx ends.
func (s *Service) Run(ctx context.Context) {
	t := time.NewTicker(15 * time.Second)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			rows, err := s.pool.Query(ctx, `SELECT id::text FROM hypervisor_connections WHERE enabled AND (last_sync_at IS NULL OR last_sync_at + make_interval(mins => interval_minutes) <= $1)`, s.now())
			if err != nil {
				continue
			}
			var due []string
			for rows.Next() {
				var id string
				if rows.Scan(&id) == nil {
					due = append(due, id)
				}
			}
			rows.Close()
			for _, id := range due {
				_, _ = s.Sync(ctx, id, "schedule")
			}
		}
	}
}

// History returns the recent syncs of a connection.
func (s *Service) History(ctx context.Context, id string) ([]map[string]any, error) {
	rows, err := s.pool.Query(ctx, `SELECT started_at, finished_at, status, vms_seen, created, updated, missing, error, trigger FROM hypervisor_syncs WHERE connection_id::text=$1 ORDER BY started_at DESC, id DESC LIMIT 50`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var st, fin *time.Time
		var status, errText, trig string
		var seen, created, updated, missing int
		if err := rows.Scan(&st, &fin, &status, &seen, &created, &updated, &missing, &errText, &trig); err != nil {
			return nil, err
		}
		out = append(out, map[string]any{"started_at": st, "finished_at": fin, "status": status, "vms_seen": seen, "created": created, "updated": updated, "missing": missing, "error": errText, "trigger": trig})
	}
	return out, rows.Err()
}
