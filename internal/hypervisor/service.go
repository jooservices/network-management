package hypervisor

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apierr"
	"github.com/jooservices/network-management/internal/platform/events"
	"github.com/jooservices/network-management/internal/platform/secret"
)

// Event types published on the bus (payloads carry the connection id).
const (
	EventSyncStarted  = "hypervisor.sync.started"
	EventSyncFinished = "hypervisor.sync.finished"
)

// SyncEvent is the payload of both sync events.
type SyncEvent struct {
	ConnectionID string `json:"connectionId"`
	Status       string `json:"status,omitempty"`
	VMs          int    `json:"vms,omitempty"`
}

// Secrets reads a stored credential for a stated purpose (the vault broker).
type Secrets interface {
	Use(ctx context.Context, credentialID uuid.UUID, purpose string) (secret.Secret, error)
}

// Service owns connections and the sync.
type Service struct {
	pool    *pgxpool.Pool
	inv     *inventory.Service
	secrets Secrets
	bus     *events.Bus
	audit   audit.Writer
	now     func() time.Time
	mu      sync.Mutex
	running map[string]bool
}

// New returns a Service. secrets and bus may be nil (a connection without a credential needs no secrets); now defaults to time.Now.
func New(pool *pgxpool.Pool, inv *inventory.Service, secrets Secrets, bus *events.Bus, now func() time.Time) *Service {
	if now == nil {
		now = time.Now
	}
	return &Service{pool: pool, inv: inv, secrets: secrets, bus: bus, now: now, running: map[string]bool{}}
}

func syncPrincipal() *identity.Principal {
	perms := map[string]bool{"node.read": true, "node.write": true}
	return &identity.Principal{UserID: "00000000-0000-0000-0000-000000000000", Name: "Hypervisor sync", Grants: []identity.Grant{{Role: "Owner", ScopeType: "all", Permissions: perms}}}
}

func (s *Service) publish(typ string, p any) {
	if s.bus != nil {
		s.bus.Publish(events.Event{Type: typ, At: s.now(), Payload: p})
	}
}

// Connection is a configured link to one hypervisor system.
type Connection struct {
	ID           string     `json:"id"`
	Name         string     `json:"name"`
	Type         string     `json:"type"`
	Endpoint     string     `json:"endpoint"`
	CredentialID *string    `json:"credential_id"`
	TLSMode      string     `json:"tls_mode"`
	TLSPin       string     `json:"tls_pin,omitempty"`
	Interval     int        `json:"interval_minutes"`
	Enabled      bool       `json:"enabled"`
	HostNodeID   *string    `json:"host_node_id"`
	LastSyncAt   *time.Time `json:"last_sync_at"`
	LastStatus   string     `json:"last_status"`
	LastDuration int        `json:"last_duration_ms"`
	LastVMCount  int        `json:"last_vm_count"`
	LastError    string     `json:"last_error"`
	Version      int        `json:"version"`
	CreatedAt    time.Time  `json:"created_at"`
	VMsMissing   int        `json:"vms_missing"`
}

const connCols = `c.id::text, c.name, c.type, c.endpoint, c.credential_id::text, c.tls_mode, c.tls_pin, c.interval_minutes, c.enabled, c.host_node_id::text,
	c.last_sync_at, c.last_status, c.last_duration_ms, c.last_vm_count, c.last_error, c.version, c.created_at,
	(SELECT count(*) FROM hypervisor_vms v WHERE v.connection_id = c.id AND v.missing_since IS NOT NULL)`

func scanConn(r pgx.Row) (*Connection, error) {
	var c Connection
	err := r.Scan(&c.ID, &c.Name, &c.Type, &c.Endpoint, &c.CredentialID, &c.TLSMode, &c.TLSPin, &c.Interval, &c.Enabled, &c.HostNodeID,
		&c.LastSyncAt, &c.LastStatus, &c.LastDuration, &c.LastVMCount, &c.LastError, &c.Version, &c.CreatedAt, &c.VMsMissing)
	return &c, err
}

// List returns every connection.
func (s *Service) List(ctx context.Context) ([]*Connection, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+connCols+` FROM hypervisor_connections c ORDER BY lower(c.name)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Connection{}
	for rows.Next() {
		c, err := scanConn(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// Get returns one connection.
func (s *Service) Get(ctx context.Context, id string) (*Connection, error) {
	uid, err := uuid.Parse(id)
	if err != nil {
		return nil, apierr.NotFound
	}
	c, err := scanConn(s.pool.QueryRow(ctx, `SELECT `+connCols+` FROM hypervisor_connections c WHERE c.id=$1`, uid))
	if err != nil {
		return nil, apierr.NotFound
	}
	return c, nil
}

// Input creates or changes a connection.
type Input struct {
	Name         *string `json:"name"`
	Type         *string `json:"type"`
	Endpoint     *string `json:"endpoint"`
	CredentialID *string `json:"credential_id"`
	TLSMode      *string `json:"tls_mode"`
	TLSPin       *string `json:"tls_pin"`
	Interval     *int    `json:"interval_minutes"`
	Enabled      *bool   `json:"enabled"`
	HostNodeID   *string `json:"host_node_id"`
}

func (s *Service) validate(in *Input, creating bool) *apierr.Validation {
	v := &apierr.Validation{}
	if creating {
		if in.Name == nil || strings.TrimSpace(*in.Name) == "" {
			v.Add("name", "required", "Give the connection a name.")
		}
		if in.Type == nil {
			v.Add("type", "required", "Choose the type.")
		}
		if in.Endpoint == nil || strings.TrimSpace(*in.Endpoint) == "" {
			v.Add("endpoint", "required", "Enter the address of the system.")
		}
	}
	if in.Type != nil {
		known := false
		for _, t := range []string{"esxi", "vcenter", "truenas", "synology", "virtualbox", "lab"} {
			known = known || t == *in.Type
		}
		if !known {
			v.Add("type", "invalid", "Choose esxi, vcenter, truenas, synology or virtualbox.")
		}
	}
	if in.TLSMode != nil && *in.TLSMode != "verify" && *in.TLSMode != "pin" && *in.TLSMode != "skip" {
		v.Add("tls_mode", "invalid", "Choose verify, pin or skip.")
	}
	if in.TLSMode != nil && *in.TLSMode == "pin" && (in.TLSPin == nil || *in.TLSPin == "") {
		v.Add("tls_pin", "required", "Give the certificate fingerprint to pin.")
	}
	if in.Interval != nil && (*in.Interval < 1 || *in.Interval > 60) {
		v.Add("interval_minutes", "out_of_range", "Choose 1 to 60 minutes.")
	}
	return v
}

func endpointHost(endpoint string) string {
	u, err := url.Parse(endpoint)
	if err != nil || u.Host == "" {
		return strings.TrimSpace(endpoint)
	}
	return u.Hostname()
}

// hostNode finds or creates the node that stands for the hypervisor itself.
func (s *Service) hostNode(ctx context.Context, p *identity.Principal, name, endpoint, explicit string) (string, error) {
	if explicit != "" {
		if _, err := s.inv.Get(ctx, p, explicit); err != nil {
			return "", apierr.Field("host_node_id", "unknown", "No such device.")
		}
		return explicit, nil
	}
	ip := endpointHost(endpoint)
	rows, err := s.pool.Query(ctx, `SELECT n.id::text, n.name FROM node_ips i JOIN nodes n ON n.id=i.node_id WHERE host(i.ip)=$1 AND n.archived_at IS NULL`, ip)
	if err != nil {
		return "", err
	}
	var ids, names []string
	for rows.Next() {
		var id, nm string
		if rows.Scan(&id, &nm) == nil {
			ids, names = append(ids, id), append(names, nm)
		}
	}
	rows.Close()
	switch {
	case len(ids) == 1:
		return ids[0], nil
	case len(ids) > 1:
		return "", apierr.Conflict("host_ambiguous", "Several devices have that address", "Pick the host device: "+strings.Join(names, ", ")+" (send host_node_id).")
	}
	zones, err := s.inv.Zones(ctx)
	if err != nil || len(zones) == 0 {
		return "", fmt.Errorf("no zone to place the host in")
	}
	typ := "hypervisor"
	in := inventory.NodeInput{Name: &name, Type: &typ, Zone: &zones[0].Name}
	if addr := ip; len(addr) > 0 && addr[0] >= '0' && addr[0] <= '9' {
		ips := []string{addr}
		in.IPs = &ips
	}
	n, err := s.inv.Create(ctx, p, in, inventory.SourceHypervisor)
	if err != nil {
		return "", err
	}
	return n.ID, nil
}

// Create adds a connection and links (or creates) its host device.
func (s *Service) Create(ctx context.Context, p *identity.Principal, in Input) (*Connection, error) {
	if v := s.validate(&in, true); !v.Empty() {
		return nil, v
	}
	var taken bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM hypervisor_connections WHERE lower(name)=lower($1))`, strings.TrimSpace(*in.Name)).Scan(&taken); err != nil {
		return nil, err
	}
	if taken {
		return nil, apierr.Conflict("connection_name_taken", "That name is used", "Choose another name.")
	}
	hostName := strings.TrimSpace(*in.Name) + " host"
	explicit := ""
	if in.HostNodeID != nil {
		explicit = *in.HostNodeID
	}
	host, err := s.hostNode(ctx, syncPrincipal(), hostName, *in.Endpoint, explicit)
	if err != nil {
		return nil, err
	}
	interval, enabled, tls := 5, true, "verify"
	if in.Interval != nil {
		interval = *in.Interval
	}
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	if in.TLSMode != nil {
		tls = *in.TLSMode
	}
	pin := ""
	if in.TLSPin != nil {
		pin = *in.TLSPin
	}
	id := uuid.Must(uuid.NewV7())
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO hypervisor_connections (id, name, type, endpoint, credential_id, tls_mode, tls_pin, interval_minutes, enabled, host_node_id) VALUES ($1,$2,$3,$4,$5::uuid,$6,$7,$8,$9,$10)`,
		id, strings.TrimSpace(*in.Name), *in.Type, strings.TrimSpace(*in.Endpoint), in.CredentialID, tls, pin, interval, enabled, host); err != nil {
		if strings.Contains(err.Error(), "hypervisor_connections_name") {
			return nil, apierr.Conflict("connection_name_taken", "That name is used", "Choose another name.")
		}
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "hypervisor.connection.created", TargetType: "connection", TargetID: id.String(), TargetName: *in.Name, Detail: map[string]any{"type": *in.Type, "endpoint": *in.Endpoint}}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.Get(ctx, id.String())
}

// Update changes a connection (optimistic: pass the version you read).
func (s *Service) Update(ctx context.Context, p *identity.Principal, id string, in Input, version int) (*Connection, error) {
	cur, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	if version <= 0 {
		return nil, apierr.PreconditionRequired
	}
	if version != cur.Version {
		return nil, apierr.PreconditionFailed
	}
	if v := s.validate(&in, false); !v.Empty() {
		return nil, v
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE hypervisor_connections SET name=coalesce($2,name), endpoint=coalesce($3,endpoint), credential_id=coalesce($4::uuid,credential_id), tls_mode=coalesce($5,tls_mode),
		tls_pin=coalesce($6,tls_pin), interval_minutes=coalesce($7,interval_minutes), enabled=coalesce($8,enabled), version=version+1 WHERE id::text=$1`,
		id, in.Name, in.Endpoint, in.CredentialID, in.TLSMode, in.TLSPin, in.Interval, in.Enabled); err != nil {
		if strings.Contains(err.Error(), "hypervisor_connections_name") {
			return nil, apierr.Conflict("connection_name_taken", "That name is used", "Choose another name.")
		}
		return nil, err
	}
	action := "hypervisor.connection.updated"
	if in.Enabled != nil && *in.Enabled != cur.Enabled {
		action = map[bool]string{true: "hypervisor.connection.enabled", false: "hypervisor.connection.disabled"}[*in.Enabled]
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: action, TargetType: "connection", TargetID: id, TargetName: cur.Name}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// Delete removes a connection. What happens to its VMs must be chosen: "keep" leaves them as ordinary manual nodes, "archive"
// archives them. The host device is always kept.
func (s *Service) Delete(ctx context.Context, p *identity.Principal, id, vms string) error {
	cur, err := s.Get(ctx, id)
	if err != nil {
		return err
	}
	var n int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM hypervisor_vms WHERE connection_id::text=$1`, id).Scan(&n); err != nil {
		return err
	}
	if n > 0 && vms != "keep" && vms != "archive" {
		return apierr.Field("vms", "required", "Say what happens to the "+fmt.Sprint(n)+" VMs: keep them as manual devices, or archive them.")
	}
	if vms == "archive" {
		rows, err := s.pool.Query(ctx, `SELECT node_id::text FROM hypervisor_vms WHERE connection_id::text=$1`, id)
		if err != nil {
			return err
		}
		var ids []string
		for rows.Next() {
			var nid string
			if rows.Scan(&nid) == nil {
				ids = append(ids, nid)
			}
		}
		rows.Close()
		for _, nid := range ids {
			node, err := s.inv.Get(ctx, syncPrincipal(), nid)
			if err != nil || node.Archived {
				continue
			}
			if _, err := s.inv.Archive(ctx, syncPrincipal(), nid, node.Version); err != nil {
				return err
			}
		}
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `DELETE FROM hypervisor_connections WHERE id::text=$1`, id); err != nil {
		return err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "hypervisor.connection.deleted", TargetType: "connection", TargetID: id, TargetName: cur.Name, Detail: map[string]any{"vms": vms, "vm_count": n}}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Service) config(ctx context.Context, typ, endpoint, tls, pin string, credential *string, purpose string) (Config, error) {
	cfg := Config{Type: typ, Endpoint: endpoint, TLSMode: tls, TLSPin: pin}
	if credential != nil && *credential != "" {
		if s.secrets == nil {
			return cfg, fmt.Errorf("no vault is available to read the credential")
		}
		cid, err := uuid.Parse(*credential)
		if err != nil {
			return cfg, apierr.Field("credential_id", "invalid", "That is not a credential id.")
		}
		sec, err := s.secrets.Use(ctx, cid, purpose)
		if err != nil {
			return cfg, apierr.Field("credential_id", "unknown", "That credential cannot be used.")
		}
		cfg.Secret = sec
	}
	return cfg, nil
}

// Test tries a connection, saved or not, and reports what it found.
func (s *Service) Test(ctx context.Context, typ, endpoint, tls, pin string, credential *string) (*TestResult, error) {
	if tls == "" {
		tls = "verify"
	}
	bad := &apierr.Validation{}
	if typ == "" || endpoint == "" {
		bad.Add("endpoint", "required", "Give the type and the address.")
		return nil, bad
	}
	cfg, err := s.config(ctx, typ, endpoint, tls, pin, credential, "hypervisor-test")
	if err != nil {
		return nil, err
	}
	c, err := build(cfg)
	if err != nil {
		return nil, apierr.Field("type", "unavailable", err.Error())
	}
	tctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	r, err := c.Test(tctx)
	if err != nil {
		return nil, apierr.New(502, "connection_failed", "The connection test failed", err.Error())
	}
	return &r, nil
}

// TestSaved tests a saved connection.
func (s *Service) TestSaved(ctx context.Context, id string) (*TestResult, error) {
	c, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	return s.Test(ctx, c.Type, c.Endpoint, c.TLSMode, c.TLSPin, c.CredentialID)
}
