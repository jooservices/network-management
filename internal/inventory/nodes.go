package inventory

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	"github.com/jooservices/network-management/internal/platform/events"
)

// Service holds the inventory logic.
type Service struct {
	pool  *pgxpool.Pool
	bus   *events.Bus
	audit audit.Writer
	now   func() time.Time
}

// New returns a service. bus may be nil.
func New(pool *pgxpool.Pool, bus *events.Bus) *Service {
	return &Service{pool: pool, bus: bus, now: time.Now}
}

const (
	EventNodeChanged = "node.changed"
	EventLinkChanged = "link.changed"
)

// NodeInput is the body of create and update. A nil field means "leave as it is".
type NodeInput struct {
	Name       *string         `json:"name"`
	Type       *string         `json:"type"`
	Zone       *string         `json:"zone"`
	LocationID *string         `json:"location_id"`
	Vendor     *string         `json:"vendor"`
	Series     *string         `json:"series"`
	Model      *string         `json:"model"`
	Platform   *string         `json:"platform"`
	Serial     *string         `json:"serial"`
	Firmware   *string         `json:"firmware"`
	AssetTag   *string         `json:"asset_tag"`
	Notes      *string         `json:"notes"`
	Tags       *[]string       `json:"tags"`
	IPs        *[]string       `json:"ips"`
	Interfaces *[]InterfaceIn  `json:"interfaces"`
	Services   *[]OpenPort     `json:"services"`
	Custom     *map[string]any `json:"custom"`
	HostID     *string         `json:"host_id"`
	Locked     *bool           `json:"identity_locked"`
	VMState    *string         `json:"vm_state"`
}

// InterfaceIn is an interface in a request.
type InterfaceIn struct {
	Name  string `json:"name"`
	MAC   string `json:"mac"`
	Speed string `json:"speed"`
	Up    bool   `json:"up"`
}

// Source says who is changing a node, which decides whether identity locks apply.
type Source string

const (
	SourceManual     Source = "manual"
	SourceDiscovery  Source = "discovery"
	SourceHypervisor Source = "hypervisor"
	SourceImport     Source = "import"
)

func trim(p *string) {
	if p != nil {
		*p = strings.TrimSpace(*p)
	}
}

func uniqueViolation(err error) string {
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "23505" {
		return pe.ConstraintName
	}
	return ""
}

func canWrite(p *identity.Principal, zone string) bool {
	return p != nil && p.CanIn("node.write", zone)
}

func (s *Service) zoneID(ctx context.Context, q pgx.Tx, name string) (uuid.UUID, string, error) {
	var id uuid.UUID
	var canon string
	err := q.QueryRow(ctx, `SELECT id, name FROM zones WHERE lower(name)=lower($1)`, name).Scan(&id, &canon)
	return id, canon, err
}

// validate checks a NodeInput and, when creating, that the required fields are present.
func (s *Service) validate(ctx context.Context, tx pgx.Tx, in *NodeInput, create bool) (*apierr.Validation, error) {
	v := &apierr.Validation{}
	for _, p := range []*string{in.Name, in.Type, in.Zone, in.Vendor, in.Series, in.Model, in.Platform, in.Serial, in.Firmware, in.AssetTag} {
		trim(p)
	}
	if create && (in.Name == nil || *in.Name == "") {
		v.Add("name", "field_required", "Enter a name.")
	}
	if in.Name != nil && (len([]rune(*in.Name)) == 0 || len([]rune(*in.Name)) > 100) && !(create && *in.Name == "") {
		v.Add("name", "field_invalid", "The name must be 1 to 100 characters.")
	}
	if create && (in.Type == nil || *in.Type == "") {
		v.Add("type", "field_required", "Choose a device type.")
	}
	var fields []TypeField
	if in.Type != nil && *in.Type != "" {
		var raw []byte
		if err := tx.QueryRow(ctx, `SELECT fields FROM node_types WHERE id=$1`, *in.Type).Scan(&raw); err != nil {
			v.Add("type", "type_unknown", "That device type does not exist.")
		} else {
			_ = json.Unmarshal(raw, &fields)
		}
	}
	if in.Zone != nil && *in.Zone != "" {
		if _, _, err := s.zoneID(ctx, tx, *in.Zone); err != nil {
			v.Add("zone", "zone_unknown", "That zone does not exist. Create it first.")
		}
	}
	if in.IPs != nil {
		seen := map[string]bool{}
		for i, ip := range *in.IPs {
			a, err := netip.ParseAddr(strings.TrimSpace(ip))
			if err != nil {
				v.Add(fmt.Sprintf("ips[%d]", i), "ip_invalid", fmt.Sprintf("%q is not a valid IP address.", ip))
				continue
			}
			(*in.IPs)[i] = a.String()
			if seen[a.String()] {
				v.Add(fmt.Sprintf("ips[%d]", i), "ip_duplicate", "This address is listed twice.")
			}
			seen[a.String()] = true
		}
	}
	if in.Interfaces != nil {
		names := map[string]bool{}
		for i := range *in.Interfaces {
			f := &(*in.Interfaces)[i]
			f.Name = strings.TrimSpace(f.Name)
			if f.Name == "" {
				v.Add(fmt.Sprintf("interfaces[%d].name", i), "field_required", "Enter the interface name.")
			}
			if names[strings.ToLower(f.Name)] {
				v.Add(fmt.Sprintf("interfaces[%d].name", i), "interface_duplicate", "This interface name is used twice.")
			}
			names[strings.ToLower(f.Name)] = true
			if f.MAC != "" {
				hw, err := net.ParseMAC(strings.TrimSpace(f.MAC))
				if err != nil {
					v.Add(fmt.Sprintf("interfaces[%d].mac", i), "mac_invalid", "Use the format aa:bb:cc:dd:ee:ff.")
				} else {
					f.MAC = hw.String()
				}
			}
		}
	}
	if in.Services != nil {
		for i, sv := range *in.Services {
			if sv.Port < 1 || sv.Port > 65535 {
				v.Add(fmt.Sprintf("services[%d].port", i), "port_invalid", "A port is a number from 1 to 65535.")
			}
			if sv.Proto != "tcp" && sv.Proto != "udp" {
				v.Add(fmt.Sprintf("services[%d].proto", i), "field_invalid", "The protocol is tcp or udp.")
			}
		}
	}
	if in.Tags != nil {
		out := make([]string, 0, len(*in.Tags))
		seen := map[string]bool{}
		for _, t := range *in.Tags {
			t = strings.ToLower(strings.TrimSpace(t))
			if t == "" || seen[t] {
				continue
			}
			if len([]rune(t)) > 40 {
				v.Add("tags", "field_invalid", "A tag is up to 40 characters.")
			}
			seen[t] = true
			out = append(out, t)
		}
		sort.Strings(out)
		*in.Tags = out
	}
	if in.Custom != nil {
		for _, f := range fields {
			val, has := (*in.Custom)[f.Key]
			if f.Required && !has && create {
				v.Add("custom."+f.Key, "field_required", f.Label+" is required for this type.")
			}
			if !has || val == nil {
				continue
			}
			switch f.Type {
			case "number":
				if _, ok := val.(float64); !ok {
					v.Add("custom."+f.Key, "field_invalid", f.Label+" must be a number.")
				}
			case "bool":
				if _, ok := val.(bool); !ok {
					v.Add("custom."+f.Key, "field_invalid", f.Label+" must be true or false.")
				}
			case "select":
				str, _ := val.(string)
				ok := false
				for _, o := range f.Options {
					ok = ok || o == str
				}
				if !ok {
					v.Add("custom."+f.Key, "field_invalid", f.Label+" must be one of: "+strings.Join(f.Options, ", ")+".")
				}
			default:
				if _, ok := val.(string); !ok {
					v.Add("custom."+f.Key, "field_invalid", f.Label+" must be text.")
				}
			}
		}
	}
	if in.Locked != nil && create {
		return v, nil
	}
	return v, nil
}

// Create adds a node.
func (s *Service) Create(ctx context.Context, p *identity.Principal, in NodeInput, src Source) (*Node, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	v, err := s.validate(ctx, tx, &in, true)
	if err != nil {
		return nil, err
	}
	if !v.Empty() {
		return nil, v
	}
	zone := "Unassigned"
	if in.Zone != nil && *in.Zone != "" {
		zone = *in.Zone
	}
	zid, zname, err := s.zoneID(ctx, tx, zone)
	if err != nil {
		return nil, apierr.Field("zone", "zone_unknown", "That zone does not exist. Create it first.")
	}
	if !canWrite(p, zname) {
		return nil, apierr.Forbidden
	}
	id, _ := uuid.NewV7()
	prov := map[string]any{}
	at := s.now().UTC().Format(time.RFC3339)
	for k, set := range map[string]bool{"name": true, "type": true, "vendor": in.Vendor != nil, "series": in.Series != nil, "model": in.Model != nil, "platform": in.Platform != nil, "serial": in.Serial != nil} {
		if set {
			prov[k] = map[string]string{"source": string(src), "at": at}
		}
	}
	tags := []string{}
	if in.Tags != nil {
		tags = *in.Tags
	}
	custom := map[string]any{}
	if in.Custom != nil {
		custom = *in.Custom
	}
	provJSON, _ := json.Marshal(prov)
	customJSON, _ := json.Marshal(custom)
	var loc any
	if in.LocationID != nil && *in.LocationID != "" {
		loc = *in.LocationID
	}
	var host any
	if in.HostID != nil && *in.HostID != "" {
		host = *in.HostID
	}
	origin := string(src)
	if _, err := tx.Exec(ctx, `INSERT INTO nodes (id, name, type_id, zone_id, location_id, vendor, series, model, platform, serial, firmware, asset_tag, notes, tags, origin, provenance, custom, host_id, vm_state, first_seen_at, identity_locked)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,now(),$20)`,
		id, *in.Name, *in.Type, zid, loc, str(in.Vendor), str(in.Series), str(in.Model), str(in.Platform), str(in.Serial), str(in.Firmware), str(in.AssetTag), str(in.Notes), tags, origin, provJSON, customJSON, host, str(in.VMState), in.Locked != nil && *in.Locked); err != nil {
		return nil, mapWriteErr(err, *in.Name, zname)
	}
	if err := s.writeChildren(ctx, tx, id, &in); err != nil {
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: actor(p, src), Action: "node.created", TargetType: "node", TargetID: id.String(), TargetName: *in.Name, Detail: map[string]any{"type": *in.Type, "zone": zname, "source": string(src)}}); err != nil {
		return nil, err
	}
	n, err := s.load(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.publish(EventNodeChanged, map[string]any{"id": id.String(), "action": "created"})
	return n, nil
}

func actor(p *identity.Principal, src Source) audit.Actor {
	if p != nil {
		return p.Actor()
	}
	return audit.System(string(src))
}

func str(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func mapWriteErr(err error, name, zone string) error {
	switch uniqueViolation(err) {
	case "nodes_name_zone_idx":
		return apierr.Conflict("node_name_taken", "That name is taken", fmt.Sprintf("A node named %s already exists in zone %s.", name, zone))
	case "nodes_serial_idx":
		return apierr.Conflict("serial_taken", "That serial number is already in the inventory", "Another node of the same vendor has this serial number.")
	}
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "23503" {
		return apierr.Field("location_id", "reference_unknown", "That location or host does not exist.")
	}
	return err
}

func (s *Service) writeChildren(ctx context.Context, tx pgx.Tx, id uuid.UUID, in *NodeInput) error {
	if in.IPs != nil {
		if _, err := tx.Exec(ctx, `DELETE FROM node_ips WHERE node_id=$1`, id); err != nil {
			return err
		}
		for i, ip := range *in.IPs {
			if _, err := tx.Exec(ctx, `INSERT INTO node_ips (node_id, ip, is_primary) VALUES ($1,$2,$3)`, id, ip, i == 0); err != nil {
				return err
			}
		}
	}
	if in.Interfaces != nil {
		if _, err := tx.Exec(ctx, `DELETE FROM interfaces WHERE node_id=$1`, id); err != nil {
			return err
		}
		for _, f := range *in.Interfaces {
			var mac any
			if f.MAC != "" {
				mac = f.MAC
			}
			iid, _ := uuid.NewV7()
			if _, err := tx.Exec(ctx, `INSERT INTO interfaces (id, node_id, name, mac, speed, oper_up) VALUES ($1,$2,$3,$4,$5,$6)`, iid, id, f.Name, mac, f.Speed, f.Up); err != nil {
				return err
			}
		}
	}
	if in.Services != nil {
		if _, err := tx.Exec(ctx, `DELETE FROM node_services WHERE node_id=$1`, id); err != nil {
			return err
		}
		for _, sv := range *in.Services {
			st := sv.State
			if st == "" {
				st = "open"
			}
			if _, err := tx.Exec(ctx, `INSERT INTO node_services (node_id, port, proto, name, state) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (node_id, port, proto) DO UPDATE SET name=EXCLUDED.name, state=EXCLUDED.state`, id, sv.Port, sv.Proto, sv.Name, st); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Service) publish(typ string, payload any) {
	if s.bus != nil {
		s.bus.Publish(events.Event{Type: typ, Payload: payload})
	}
}

// load reads one node with its children.
func (s *Service) load(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, ids ...uuid.UUID) (*Node, error) {
	list, err := s.loadMany(ctx, q, ids)
	if err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, apierr.NotFound
	}
	return list[0], nil
}

const nodeCols = `n.id, n.name, n.type_id, z.name, z.id, n.location_id, n.vendor, n.series, n.model, n.platform, n.serial, n.firmware, n.asset_tag, n.notes, n.tags, n.status, n.flags, n.origin,
	n.identity_locked, n.provenance, n.custom, n.host_id, n.vm_state, n.pos_x, n.pos_y, n.version, n.archived_at IS NOT NULL, n.archived_at, n.first_seen_at, n.last_seen_at`

// idStrings lists the ids of the archived nodes as text, the form the audit trail keeps them in.
func idStrings(ids []uuid.UUID, byID map[uuid.UUID]*Node) []string {
	out := []string{}
	for _, id := range ids {
		if byID[id].Archived {
			out = append(out, id.String())
		}
	}
	return out
}

func (s *Service) loadMany(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, ids []uuid.UUID) ([]*Node, error) {
	rows, err := q.Query(ctx, `SELECT `+nodeCols+` FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	byID := map[uuid.UUID]*Node{}
	for rows.Next() {
		n := &Node{}
		var id, zid uuid.UUID
		var loc, host *uuid.UUID
		var prov, custom []byte
		var px, py *float64
		if err := rows.Scan(&id, &n.Name, &n.Type, &n.Zone, &zid, &loc, &n.Vendor, &n.Series, &n.Model, &n.Platform, &n.Serial, &n.Firmware, &n.AssetTag, &n.Notes, &n.Tags, &n.Status, &n.Flags, &n.Origin,
			&n.Locked, &prov, &custom, &host, &n.VMState, &px, &py, &n.Version, &n.Archived, &n.ArchivedAt, &n.FirstSeen, &n.LastSeen); err != nil {
			rows.Close()
			return nil, err
		}
		n.ID, n.ZoneID = id.String(), zid.String()
		if loc != nil {
			x := loc.String()
			n.LocationID = &x
		}
		if host != nil {
			x := host.String()
			n.HostID = &x
		}
		if px != nil && py != nil {
			n.Pos = &Position{*px, *py}
		}
		_ = json.Unmarshal(prov, &n.Provenance)
		_ = json.Unmarshal(custom, &n.Custom)
		n.IPs, n.Interfaces, n.Services = []IP{}, []Interface{}, []OpenPort{}
		byID[id] = n
	}
	rows.Close()
	if len(byID) == 0 {
		return nil, nil
	}
	got := make([]uuid.UUID, 0, len(byID))
	for id := range byID {
		got = append(got, id)
	}
	if r, err := q.Query(ctx, `SELECT node_id, host(ip), is_primary FROM node_ips WHERE node_id = ANY($1) ORDER BY is_primary DESC, ip`, got); err == nil {
		for r.Next() {
			var id uuid.UUID
			var ip IP
			if err := r.Scan(&id, &ip.IP, &ip.Primary); err == nil {
				byID[id].IPs = append(byID[id].IPs, ip)
			}
		}
		r.Close()
	} else {
		return nil, err
	}
	if r, err := q.Query(ctx, `SELECT id, node_id, name, COALESCE(mac::text,''), speed, oper_up FROM interfaces WHERE node_id = ANY($1) ORDER BY name`, got); err == nil {
		for r.Next() {
			var id, nid uuid.UUID
			var f Interface
			if err := r.Scan(&id, &nid, &f.Name, &f.MAC, &f.Speed, &f.Up); err == nil {
				f.ID = id.String()
				byID[nid].Interfaces = append(byID[nid].Interfaces, f)
			}
		}
		r.Close()
	} else {
		return nil, err
	}
	if r, err := q.Query(ctx, `SELECT node_id, port, proto, name, state FROM node_services WHERE node_id = ANY($1) ORDER BY port`, got); err == nil {
		for r.Next() {
			var nid uuid.UUID
			var sv OpenPort
			if err := r.Scan(&nid, &sv.Port, &sv.Proto, &sv.Name, &sv.State); err == nil {
				byID[nid].Services = append(byID[nid].Services, sv)
			}
		}
		r.Close()
	} else {
		return nil, err
	}
	// Who archived a node comes from the audit trail (the newest "node.archived" event of that node).
	if r, err := q.Query(ctx, `SELECT DISTINCT ON (target_id) target_id, actor_name FROM audit_events WHERE action='node.archived' AND target_type='node' AND target_id = ANY($1) ORDER BY target_id, id DESC`, idStrings(got, byID)); err == nil {
		for r.Next() {
			var tid, who string
			if err := r.Scan(&tid, &who); err == nil {
				if id, perr := uuid.Parse(tid); perr == nil && byID[id] != nil && byID[id].Archived {
					byID[id].ArchivedBy = who
				}
			}
		}
		r.Close()
	}
	out := make([]*Node, 0, len(ids))
	for _, id := range ids {
		if n := byID[id]; n != nil {
			out = append(out, n)
		}
	}
	return out, nil
}

// visibleZones returns nil when the person sees every zone, or the zone names they may see.
func visibleZones(p *identity.Principal, perm string) []string {
	if p.Can(perm) {
		return nil
	}
	var zs []string
	for _, g := range p.Grants {
		if g.Permissions[perm] && g.ScopeType == "zone" {
			zs = append(zs, g.ScopeValue)
		}
	}
	if zs == nil {
		zs = []string{}
	}
	return zs
}

// Get returns one node the caller may see.
func (s *Service) Get(ctx context.Context, p *identity.Principal, id string) (*Node, error) {
	uid, err := uuid.Parse(id)
	if err != nil {
		return nil, apierr.NotFound
	}
	n, err := s.load(ctx, s.pool, uid)
	if err != nil {
		return nil, err
	}
	if !p.CanIn("node.read", n.Zone) {
		return nil, apierr.NotFound
	}
	return n, nil
}

// List returns a page of nodes and the total that match.
func (s *Service) List(ctx context.Context, p *identity.Principal, q Query) ([]*Node, int, error) {
	if q.Limit <= 0 || q.Limit > 500 {
		q.Limit = 50
	}
	q.Zones = visibleZones(p, "node.read")
	where := []string{"TRUE"}
	var args []any
	arg := func(v any) string { args = append(args, v); return fmt.Sprintf("$%d", len(args)) }
	if q.Archived {
		where = append(where, "n.archived_at IS NOT NULL")
	} else {
		where = append(where, "n.archived_at IS NULL")
	}
	if q.Zones != nil {
		where = append(where, "z.name = ANY("+arg(q.Zones)+")")
	}
	if q.Zone != "" {
		where = append(where, "lower(z.name) = lower("+arg(q.Zone)+")")
	}
	if q.Type != "" {
		where = append(where, "n.type_id = "+arg(q.Type))
	}
	if q.Status != "" {
		where = append(where, "n.status = "+arg(q.Status))
	}
	if q.Tag != "" {
		where = append(where, arg(strings.ToLower(q.Tag))+" = ANY(n.tags)")
	}
	if t := strings.TrimSpace(q.Q); t != "" {
		like := arg("%" + escapeLike(t) + "%")
		where = append(where, "(n.name ILIKE "+like+" OR n.vendor ILIKE "+like+" OR n.series ILIKE "+like+" OR n.model ILIKE "+like+" OR n.platform ILIKE "+like+" OR n.serial ILIKE "+like+
			" OR array_to_string(n.tags,' ') ILIKE "+like+" OR EXISTS (SELECT 1 FROM node_ips i WHERE i.node_id=n.id AND host(i.ip) ILIKE "+like+") OR EXISTS (SELECT 1 FROM interfaces f WHERE f.node_id=n.id AND f.mac::text ILIKE "+like+"))")
	}
	w := strings.Join(where, " AND ")
	var total int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM nodes n JOIN zones z ON z.id=n.zone_id JOIN node_types t ON t.id=n.type_id WHERE `+w, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	order := map[string]string{
		"name": "lower(n.name)", "type": "t.label", "zone": "z.name", "seen": "n.last_seen_at",
		"status": "CASE n.status WHEN 'offline' THEN 0 WHEN 'degraded' THEN 1 WHEN 'unknown' THEN 2 WHEN 'maintenance' THEN 3 ELSE 4 END",
		"ip":     "(SELECT ip FROM node_ips WHERE node_id=n.id ORDER BY is_primary DESC, ip LIMIT 1)",
	}[q.Sort]
	if order == "" {
		order = "lower(n.name)"
	}
	dir := "ASC"
	if q.Desc {
		dir = "DESC"
	}
	rows, err := s.pool.Query(ctx, `SELECT n.id FROM nodes n JOIN zones z ON z.id=n.zone_id JOIN node_types t ON t.id=n.type_id WHERE `+w+` ORDER BY `+order+` `+dir+` NULLS LAST, n.id LIMIT `+arg(q.Limit)+` OFFSET `+arg(q.Offset), args...)
	if err != nil {
		return nil, 0, err
	}
	var ids []uuid.UUID
	for rows.Next() {
		var id uuid.UUID
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, 0, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if len(ids) == 0 {
		return []*Node{}, total, nil
	}
	list, err := s.loadMany(ctx, s.pool, ids)
	return list, total, err
}

func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

// Update changes the given fields of a node. version is the value of the If-Match header the caller read.
func (s *Service) Update(ctx context.Context, p *identity.Principal, id string, in NodeInput, version int, src Source) (*Node, error) {
	uid, err := uuid.Parse(id)
	if err != nil {
		return nil, apierr.NotFound
	}
	if version <= 0 && src == SourceManual {
		return nil, apierr.PreconditionRequired
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var curVersion int
	var curName, curZone string
	var locked bool
	var archived bool
	var prov []byte
	if err := tx.QueryRow(ctx, `SELECT n.version, n.name, z.name, n.identity_locked, n.archived_at IS NOT NULL, n.provenance FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.id=$1 FOR UPDATE OF n`, uid).Scan(&curVersion, &curName, &curZone, &locked, &archived, &prov); err != nil {
		return nil, apierr.NotFound
	}
	if !canWrite(p, curZone) && src == SourceManual {
		return nil, apierr.Forbidden
	}
	if archived {
		return nil, apierr.Conflict("node_archived", "The node is archived", "Restore it before changing it.")
	}
	if version > 0 && version != curVersion {
		return nil, apierr.PreconditionFailed
	}
	v, err := s.validate(ctx, tx, &in, false)
	if err != nil {
		return nil, err
	}
	if !v.Empty() {
		return nil, v
	}
	provMap := map[string]any{}
	_ = json.Unmarshal(prov, &provMap)
	at := s.now().UTC().Format(time.RFC3339)
	sets := []string{"version = version + 1", "updated_at = now()"}
	var args []any
	arg := func(col string, v any, field string) {
		args = append(args, v)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)+1))
		if field != "" {
			provMap[field] = map[string]string{"source": string(src), "at": at}
		}
	}
	changed := []string{}
	set := func(field, col string, v any) { arg(col, v, field); changed = append(changed, field) }
	identityField := func(field, col string, p *string) {
		if p == nil {
			return
		}
		if src != SourceManual && locked {
			return // automation never overwrites a locked identity
		}
		set(field, col, *p)
	}
	if in.Name != nil {
		set("name", "name", *in.Name)
	}
	if in.Type != nil {
		set("type", "type_id", *in.Type)
	}
	if in.Zone != nil && *in.Zone != "" {
		zid, zname, err := s.zoneID(ctx, tx, *in.Zone)
		if err != nil {
			return nil, apierr.Field("zone", "zone_unknown", "That zone does not exist.")
		}
		if !canWrite(p, zname) && src == SourceManual {
			return nil, apierr.Forbidden
		}
		set("zone", "zone_id", zid)
		curZone = zname
	}
	identityField("vendor", "vendor", in.Vendor)
	identityField("series", "series", in.Series)
	identityField("model", "model", in.Model)
	identityField("platform", "platform", in.Platform)
	for field, p := range map[string]*string{"serial": in.Serial, "firmware": in.Firmware, "asset_tag": in.AssetTag, "notes": in.Notes, "vm_state": in.VMState} {
		if p != nil {
			set(field, field, *p)
		}
	}
	if in.Tags != nil {
		set("tags", "tags", *in.Tags)
	}
	if in.Locked != nil && src == SourceManual {
		set("identity_locked", "identity_locked", *in.Locked)
	}
	if in.Custom != nil {
		b, _ := json.Marshal(*in.Custom)
		set("custom", "custom", b)
	}
	if in.LocationID != nil {
		var loc any
		if *in.LocationID != "" {
			loc = *in.LocationID
		}
		set("location", "location_id", loc)
	}
	if in.HostID != nil {
		var host any
		if *in.HostID != "" {
			host = *in.HostID
		}
		set("host", "host_id", host)
	}
	if in.IPs != nil {
		changed = append(changed, "ips")
	}
	if in.Interfaces != nil {
		changed = append(changed, "interfaces")
	}
	if in.Services != nil {
		changed = append(changed, "services")
	}
	pj, _ := json.Marshal(provMap)
	args = append(args, pj)
	sets = append(sets, fmt.Sprintf("provenance = $%d", len(args)+1))
	if _, err := tx.Exec(ctx, `UPDATE nodes SET `+strings.Join(sets, ", ")+` WHERE id=$1`, append([]any{uid}, args...)...); err != nil {
		name := curName
		if in.Name != nil {
			name = *in.Name
		}
		return nil, mapWriteErr(err, name, curZone)
	}
	if err := s.writeChildren(ctx, tx, uid, &in); err != nil {
		return nil, err
	}
	name := curName
	if in.Name != nil {
		name = *in.Name
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: actor(p, src), Action: "node.updated", TargetType: "node", TargetID: id, TargetName: name, Detail: map[string]any{"fields": changed, "source": string(src)}}); err != nil {
		return nil, err
	}
	n, err := s.load(ctx, tx, uid)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.publish(EventNodeChanged, map[string]any{"id": id, "action": "updated"})
	return n, nil
}

// SetPosition stores where a node sits on the map. It is a layout detail: no version bump and no audit entry.
func (s *Service) SetPosition(ctx context.Context, p *identity.Principal, id string, x, y float64) error {
	uid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	var zone string
	if err := s.pool.QueryRow(ctx, `SELECT z.name FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.id=$1`, uid).Scan(&zone); err != nil {
		return apierr.NotFound
	}
	if !canWrite(p, zone) {
		return apierr.Forbidden
	}
	_, err = s.pool.Exec(ctx, `UPDATE nodes SET pos_x=$2, pos_y=$3 WHERE id=$1`, uid, x, y)
	return err
}

// Archive hides a node from lists, status and the map. Its history and credentials stay.
func (s *Service) Archive(ctx context.Context, p *identity.Principal, id string, version int) (*Node, error) {
	return s.setArchived(ctx, p, id, version, true)
}

// Restore brings an archived node back.
func (s *Service) Restore(ctx context.Context, p *identity.Principal, id string, version int) (*Node, error) {
	return s.setArchived(ctx, p, id, version, false)
}

func (s *Service) setArchived(ctx context.Context, p *identity.Principal, id string, version int, archive bool) (*Node, error) {
	uid, err := uuid.Parse(id)
	if err != nil {
		return nil, apierr.NotFound
	}
	if version <= 0 {
		return nil, apierr.PreconditionRequired
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var cur int
	var name, zone string
	var isArchived bool
	if err := tx.QueryRow(ctx, `SELECT n.version, n.name, z.name, n.archived_at IS NOT NULL FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.id=$1 FOR UPDATE OF n`, uid).Scan(&cur, &name, &zone, &isArchived); err != nil {
		return nil, apierr.NotFound
	}
	if !canWrite(p, zone) {
		return nil, apierr.Forbidden
	}
	if cur != version {
		return nil, apierr.PreconditionFailed
	}
	if isArchived == archive {
		return nil, apierr.Conflict("state_unchanged", "Nothing to do", "The node is already in that state.")
	}
	q := `UPDATE nodes SET archived_at = NULL, version = version + 1, updated_at = now() WHERE id=$1`
	action := "node.restored"
	if archive {
		q = `UPDATE nodes SET archived_at = now(), version = version + 1, updated_at = now() WHERE id=$1`
		action = "node.archived"
	}
	if _, err := tx.Exec(ctx, q, uid); err != nil {
		return nil, mapWriteErr(err, name, zone)
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: action, TargetType: "node", TargetID: id, TargetName: name}); err != nil {
		return nil, err
	}
	n, err := s.load(ctx, tx, uid)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.publish(EventNodeChanged, map[string]any{"id": id, "action": action})
	return n, nil
}

// Delete removes an archived node for good. The Owner must type the node's name; credentials are removed with it by the vault.
func (s *Service) Delete(ctx context.Context, p *identity.Principal, id, confirmName string) error {
	uid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	if !p.Can("node.delete") {
		return apierr.Forbidden
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var name string
	var archived bool
	if err := tx.QueryRow(ctx, `SELECT name, archived_at IS NOT NULL FROM nodes WHERE id=$1 FOR UPDATE`, uid).Scan(&name, &archived); err != nil {
		return apierr.NotFound
	}
	if !archived {
		return apierr.Conflict("not_archived", "Archive the node first", "A node can only be deleted after it was archived.")
	}
	if confirmName != name {
		return apierr.Field("confirm_name", "confirm_mismatch", "Type the node's name exactly to confirm.")
	}
	var links, ips int
	_ = tx.QueryRow(ctx, `SELECT (SELECT count(*) FROM links WHERE a_node=$1 OR b_node=$1), (SELECT count(*) FROM node_ips WHERE node_id=$1)`, uid).Scan(&links, &ips)
	if _, err := tx.Exec(ctx, `DELETE FROM nodes WHERE id=$1`, uid); err != nil {
		return err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "node.deleted", TargetType: "node", TargetID: id, TargetName: name, Detail: map[string]any{"links_removed": links, "addresses_removed": ips}}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.publish(EventNodeChanged, map[string]any{"id": id, "action": "deleted"})
	return nil
}
