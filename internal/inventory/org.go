package inventory

import (
	"context"
	"encoding/json"
	"fmt"
	"net/netip"
	"regexp"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
)

func (s *Service) record(ctx context.Context, tx pgx.Tx, p *identity.Principal, action, ttype, tid, tname string, detail map[string]any) error {
	return s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: action, TargetType: ttype, TargetID: tid, TargetName: tname, Detail: detail})
}

// ---------- links ----------

const linkCols = `id, a_node, b_node, a_port, b_port, speed, kind, confidence, confirmed, locked, hidden, down`

func scanLink(r pgx.Row) (Link, error) {
	var l Link
	var id, a, b uuid.UUID
	err := r.Scan(&id, &a, &b, &l.APort, &l.BPort, &l.Speed, &l.Kind, &l.Confidence, &l.Confirmed, &l.Locked, &l.Hidden, &l.Down)
	l.ID, l.A, l.B = id.String(), a.String(), b.String()
	return l, err
}

// Links lists links between nodes the caller can see. Hidden links are left out unless includeHidden is set.
func (s *Service) Links(ctx context.Context, p *identity.Principal, includeHidden bool) ([]Link, error) {
	zones := visibleZones(p, "node.read")
	q := `SELECT l.id, l.a_node, l.b_node, l.a_port, l.b_port, l.speed, l.kind, l.confidence, l.confirmed, l.locked, l.hidden, l.down FROM links l
		JOIN nodes a ON a.id=l.a_node AND a.archived_at IS NULL JOIN nodes b ON b.id=l.b_node AND b.archived_at IS NULL
		JOIN zones za ON za.id=a.zone_id JOIN zones zb ON zb.id=b.zone_id WHERE ($1 OR NOT l.hidden) AND ($2::text[] IS NULL OR za.name = ANY($2) OR zb.name = ANY($2)) ORDER BY l.created_at, l.id`
	rows, err := s.pool.Query(ctx, q, includeHidden, zones)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Link{}
	for rows.Next() {
		l, err := scanLink(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// CreateLink adds a manual link.
func (s *Service) CreateLink(ctx context.Context, p *identity.Principal, a, b, aPort, bPort, speed string) (*Link, error) {
	ua, err1 := uuid.Parse(a)
	ub, err2 := uuid.Parse(b)
	if err1 != nil || err2 != nil {
		return nil, apierr.Field("a", "node_unknown", "Both ends must be existing devices.")
	}
	if ua == ub {
		return nil, apierr.Field("b", "link_self", "A device cannot be linked to itself.")
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	names := map[uuid.UUID]string{}
	for _, id := range []uuid.UUID{ua, ub} {
		var name, zone string
		if err := tx.QueryRow(ctx, `SELECT n.name, z.name FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.id=$1 AND n.archived_at IS NULL`, id).Scan(&name, &zone); err != nil {
			return nil, apierr.Field("a", "node_unknown", "Both ends must be existing devices.")
		}
		if !p.CanIn("link.write", zone) {
			return nil, apierr.Forbidden
		}
		names[id] = name
	}
	aPort, bPort, speed = strings.TrimSpace(aPort), strings.TrimSpace(bPort), strings.TrimSpace(speed)
	id, _ := uuid.NewV7()
	if _, err := tx.Exec(ctx, `INSERT INTO links (id, a_node, b_node, a_port, b_port, speed, kind, confirmed) VALUES ($1,$2,$3,$4,$5,$6,'manual',true)`, id, ua, ub, aPort, bPort, speed); err != nil {
		if uniqueViolation(err) == "links_pair_idx" {
			return nil, apierr.Conflict("link_exists", "This link already exists", "These two ports are already linked.")
		}
		return nil, err
	}
	if err := s.record(ctx, tx, p, "link.created", "link", id.String(), names[ua]+" - "+names[ub], map[string]any{"a_port": aPort, "b_port": bPort, "speed": speed}); err != nil {
		return nil, err
	}
	l, err := scanLink(tx.QueryRow(ctx, `SELECT `+linkCols+` FROM links WHERE id=$1`, id))
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.publish(EventLinkChanged, map[string]any{"id": id.String(), "action": "created"})
	return &l, nil
}

// DeleteLink removes a manual link. Links found by discovery can only be hidden.
func (s *Service) DeleteLink(ctx context.Context, p *identity.Principal, id string) error {
	uid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var kind, an, bn, zone string
	if err := tx.QueryRow(ctx, `SELECT l.kind, a.name, b.name, z.name FROM links l JOIN nodes a ON a.id=l.a_node JOIN nodes b ON b.id=l.b_node JOIN zones z ON z.id=a.zone_id WHERE l.id=$1 FOR UPDATE OF l`, uid).Scan(&kind, &an, &bn, &zone); err != nil {
		return apierr.NotFound
	}
	if !p.CanIn("link.write", zone) {
		return apierr.Forbidden
	}
	if kind != "manual" {
		return apierr.Conflict("link_not_manual", "Only manual links can be deleted", "Hide this link instead.")
	}
	if _, err := tx.Exec(ctx, `DELETE FROM links WHERE id=$1`, uid); err != nil {
		return err
	}
	if err := s.record(ctx, tx, p, "link.deleted", "link", id, an+" - "+bn, map[string]any{}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.publish(EventLinkChanged, map[string]any{"id": id, "action": "deleted"})
	return nil
}

// LinkPatch changes a link. Nil means unchanged.
type LinkPatch struct {
	Confirmed *bool   `json:"confirmed"`
	Locked    *bool   `json:"locked"`
	Hidden    *bool   `json:"hidden"`
	Speed     *string `json:"speed"`
}

// UpdateLink confirms, locks, hides or re-labels a link. A locked link cannot be hidden.
func (s *Service) UpdateLink(ctx context.Context, p *identity.Principal, id string, patch LinkPatch) (*Link, error) {
	uid, err := uuid.Parse(id)
	if err != nil {
		return nil, apierr.NotFound
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	cur, err := scanLink(tx.QueryRow(ctx, `SELECT `+linkCols+` FROM links WHERE id=$1 FOR UPDATE`, uid))
	if err != nil {
		return nil, apierr.NotFound
	}
	var an, bn, zone string
	_ = tx.QueryRow(ctx, `SELECT a.name, b.name, z.name FROM links l JOIN nodes a ON a.id=l.a_node JOIN nodes b ON b.id=l.b_node JOIN zones z ON z.id=a.zone_id WHERE l.id=$1`, uid).Scan(&an, &bn, &zone)
	if !p.CanIn("link.write", zone) {
		return nil, apierr.Forbidden
	}
	if patch.Hidden != nil && *patch.Hidden && cur.Locked && (patch.Locked == nil || *patch.Locked) {
		return nil, apierr.Conflict("link_locked", "The link is locked", "Unlock it before hiding it.")
	}
	changed := []string{}
	set := func(col string, v any, name string) error {
		changed = append(changed, name)
		_, err := tx.Exec(ctx, `UPDATE links SET `+col+`=$2 WHERE id=$1`, uid, v)
		return err
	}
	if patch.Confirmed != nil {
		if err := set("confirmed", *patch.Confirmed, "confirmed"); err != nil {
			return nil, err
		}
		if *patch.Confirmed {
			if err := set("confidence", 1.0, "confidence"); err != nil {
				return nil, err
			}
		}
	}
	if patch.Locked != nil {
		if err := set("locked", *patch.Locked, "locked"); err != nil {
			return nil, err
		}
	}
	if patch.Hidden != nil {
		if err := set("hidden", *patch.Hidden, "hidden"); err != nil {
			return nil, err
		}
	}
	if patch.Speed != nil {
		if err := set("speed", strings.TrimSpace(*patch.Speed), "speed"); err != nil {
			return nil, err
		}
	}
	action := "link.updated"
	switch {
	case patch.Confirmed != nil && *patch.Confirmed:
		action = "link.confirmed"
	case patch.Hidden != nil && *patch.Hidden:
		action = "link.hidden"
	case patch.Locked != nil && *patch.Locked:
		action = "link.locked"
	}
	if err := s.record(ctx, tx, p, action, "link", id, an+" - "+bn, map[string]any{"fields": changed}); err != nil {
		return nil, err
	}
	l, err := scanLink(tx.QueryRow(ctx, `SELECT `+linkCols+` FROM links WHERE id=$1`, uid))
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.publish(EventLinkChanged, map[string]any{"id": id, "action": action})
	return &l, nil
}

// ---------- zones ----------

var colorRe = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// Zones lists zones with their device counts.
func (s *Service) Zones(ctx context.Context) ([]Zone, error) {
	rows, err := s.pool.Query(ctx, `SELECT z.id, z.name, z.color, z.description, count(n.id) FILTER (WHERE n.archived_at IS NULL) FROM zones z LEFT JOIN nodes n ON n.zone_id=z.id GROUP BY z.id ORDER BY lower(z.name)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Zone{}
	for rows.Next() {
		var z Zone
		var id uuid.UUID
		if err := rows.Scan(&id, &z.Name, &z.Color, &z.Description, &z.Nodes); err != nil {
			return nil, err
		}
		z.ID = id.String()
		out = append(out, z)
	}
	return out, rows.Err()
}

func requireAll(p *identity.Principal, perm string) error {
	if p == nil || !p.Can(perm) {
		return apierr.Forbidden
	}
	return nil
}

func validateZone(name, color string) *apierr.Validation {
	v := &apierr.Validation{}
	if n := len([]rune(strings.TrimSpace(name))); n == 0 || n > 60 {
		v.Add("name", "field_invalid", "The zone name must be 1 to 60 characters.")
	}
	if color != "" && !colorRe.MatchString(color) {
		v.Add("color", "color_invalid", "Use a colour like #1d5fd6.")
	}
	return v
}

// CreateZone adds a zone.
func (s *Service) CreateZone(ctx context.Context, p *identity.Principal, name, color, desc string) (*Zone, error) {
	if err := requireAll(p, "node.write"); err != nil {
		return nil, err
	}
	name = strings.TrimSpace(name)
	if v := validateZone(name, color); !v.Empty() {
		return nil, v
	}
	if color == "" {
		color = "#64748b"
	}
	id, _ := uuid.NewV7()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO zones (id, name, color, description) VALUES ($1,$2,$3,$4)`, id, name, color, desc); err != nil {
		if uniqueViolation(err) == "zones_name_idx" {
			return nil, apierr.Conflict("zone_name_taken", "That zone exists", fmt.Sprintf("A zone named %s already exists.", name))
		}
		return nil, err
	}
	if err := s.record(ctx, tx, p, "zone.created", "zone", id.String(), name, nil); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &Zone{ID: id.String(), Name: name, Color: color, Description: desc}, nil
}

// UpdateZone renames or recolours a zone.
func (s *Service) UpdateZone(ctx context.Context, p *identity.Principal, id string, name, color, desc *string) error {
	if err := requireAll(p, "node.write"); err != nil {
		return err
	}
	uid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	var cur Zone
	if err := s.pool.QueryRow(ctx, `SELECT name, color, description FROM zones WHERE id=$1`, uid).Scan(&cur.Name, &cur.Color, &cur.Description); err != nil {
		return apierr.NotFound
	}
	if name != nil {
		cur.Name = strings.TrimSpace(*name)
	}
	if color != nil {
		cur.Color = *color
	}
	if desc != nil {
		cur.Description = *desc
	}
	if v := validateZone(cur.Name, cur.Color); !v.Empty() {
		return v
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `UPDATE zones SET name=$2, color=$3, description=$4 WHERE id=$1`, uid, cur.Name, cur.Color, cur.Description); err != nil {
		if uniqueViolation(err) == "zones_name_idx" {
			return apierr.Conflict("zone_name_taken", "That zone exists", fmt.Sprintf("A zone named %s already exists.", cur.Name))
		}
		return err
	}
	if err := s.record(ctx, tx, p, "zone.updated", "zone", id, cur.Name, nil); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// DeleteZone removes an empty zone. "Unassigned" cannot be removed.
func (s *Service) DeleteZone(ctx context.Context, p *identity.Principal, id string) error {
	if err := requireAll(p, "node.write"); err != nil {
		return err
	}
	uid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	var name string
	var n int
	if err := s.pool.QueryRow(ctx, `SELECT z.name, (SELECT count(*) FROM nodes WHERE zone_id=z.id) FROM zones z WHERE z.id=$1`, uid).Scan(&name, &n); err != nil {
		return apierr.NotFound
	}
	if name == "Unassigned" {
		return apierr.Conflict("zone_protected", "This zone is built in", "Devices without a zone live in Unassigned, so it cannot be deleted.")
	}
	if n > 0 {
		return apierr.Conflict("zone_in_use", "The zone still has devices", fmt.Sprintf("%d devices still use this zone. Move them first.", n))
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `DELETE FROM zones WHERE id=$1`, uid); err != nil {
		return err
	}
	if err := s.record(ctx, tx, p, "zone.deleted", "zone", id, name, nil); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ---------- locations ----------

// Locations returns the whole site, room, rack tree as a flat list with parent ids.
func (s *Service) Locations(ctx context.Context) ([]Location, error) {
	rows, err := s.pool.Query(ctx, `SELECT l.id, l.parent_id, l.kind, l.name, count(n.id) FILTER (WHERE n.archived_at IS NULL) FROM locations l LEFT JOIN nodes n ON n.location_id=l.id GROUP BY l.id ORDER BY l.kind, lower(l.name)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Location{}
	for rows.Next() {
		var l Location
		var id uuid.UUID
		var parent *uuid.UUID
		if err := rows.Scan(&id, &parent, &l.Kind, &l.Name, &l.Nodes); err != nil {
			return nil, err
		}
		l.ID = id.String()
		if parent != nil {
			x := parent.String()
			l.ParentID = &x
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// CreateLocation adds a site (no parent), a room (inside a site) or a rack (inside a room).
func (s *Service) CreateLocation(ctx context.Context, p *identity.Principal, kind, name string, parent *string) (*Location, error) {
	if err := requireAll(p, "node.write"); err != nil {
		return nil, err
	}
	name = strings.TrimSpace(name)
	v := &apierr.Validation{}
	if n := len([]rune(name)); n == 0 || n > 60 {
		v.Add("name", "field_invalid", "The name must be 1 to 60 characters.")
	}
	want := map[string]string{"site": "", "room": "site", "rack": "room"}
	wantParent, ok := want[kind]
	if !ok {
		v.Add("kind", "field_invalid", "Choose site, room or rack.")
	}
	var pid any
	if ok && wantParent != "" {
		if parent == nil || *parent == "" {
			v.Add("parent_id", "field_required", fmt.Sprintf("A %s must be inside a %s.", kind, wantParent))
		} else {
			var pk string
			if err := s.pool.QueryRow(ctx, `SELECT kind FROM locations WHERE id=$1`, *parent).Scan(&pk); err != nil || pk != wantParent {
				v.Add("parent_id", "field_invalid", fmt.Sprintf("A %s must be inside a %s.", kind, wantParent))
			}
			pid = *parent
		}
	} else if ok && parent != nil && *parent != "" {
		v.Add("parent_id", "field_invalid", "A site has no parent.")
	}
	if !v.Empty() {
		return nil, v
	}
	id, _ := uuid.NewV7()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO locations (id, parent_id, kind, name) VALUES ($1,$2,$3,$4)`, id, pid, kind, name); err != nil {
		if uniqueViolation(err) == "locations_name_idx" {
			return nil, apierr.Conflict("location_name_taken", "That name is used here", fmt.Sprintf("There is already a %s named %s in this place.", kind, name))
		}
		return nil, err
	}
	if err := s.record(ctx, tx, p, "location.created", "location", id.String(), name, map[string]any{"kind": kind}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &Location{ID: id.String(), ParentID: parent, Kind: kind, Name: name}, nil
}

// DeleteLocation removes a location that has no children and no devices.
func (s *Service) DeleteLocation(ctx context.Context, p *identity.Principal, id string) error {
	if err := requireAll(p, "node.write"); err != nil {
		return err
	}
	uid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	var name string
	var kids, nodes int
	if err := s.pool.QueryRow(ctx, `SELECT l.name, (SELECT count(*) FROM locations WHERE parent_id=l.id), (SELECT count(*) FROM nodes WHERE location_id=l.id) FROM locations l WHERE l.id=$1`, uid).Scan(&name, &kids, &nodes); err != nil {
		return apierr.NotFound
	}
	if kids > 0 || nodes > 0 {
		return apierr.Conflict("location_in_use", "The location is not empty", fmt.Sprintf("%d places inside and %d devices still use this. Move them first.", kids, nodes))
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `DELETE FROM locations WHERE id=$1`, uid); err != nil {
		return err
	}
	if err := s.record(ctx, tx, p, "location.deleted", "location", id, name, nil); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ---------- subnets ----------

// Subnets lists subnets with the number of devices whose address falls inside.
func (s *Service) Subnets(ctx context.Context) ([]Subnet, error) {
	rows, err := s.pool.Query(ctx, `SELECT s.id, s.cidr::text, s.vlan_id, s.vlan_name, host(s.gateway), (SELECT count(DISTINCT i.node_id) FROM node_ips i JOIN nodes n ON n.id=i.node_id AND n.archived_at IS NULL WHERE i.ip <<= s.cidr) FROM subnets s ORDER BY s.cidr`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Subnet{}
	for rows.Next() {
		var sn Subnet
		var id uuid.UUID
		if err := rows.Scan(&id, &sn.CIDR, &sn.VLANID, &sn.VLANName, &sn.Gateway, &sn.Nodes); err != nil {
			return nil, err
		}
		sn.ID = id.String()
		out = append(out, sn)
	}
	return out, rows.Err()
}

// SubnetInput is the body of create.
type SubnetInput struct {
	CIDR     string  `json:"cidr"`
	VLANID   *int    `json:"vlan_id"`
	VLANName string  `json:"vlan_name"`
	Gateway  *string `json:"gateway"`
}

// CreateSubnet adds a subnet. Overlapping ranges are refused.
func (s *Service) CreateSubnet(ctx context.Context, p *identity.Principal, in SubnetInput) (*Subnet, error) {
	if err := requireAll(p, "node.write"); err != nil {
		return nil, err
	}
	v := &apierr.Validation{}
	pre, err := netip.ParsePrefix(strings.TrimSpace(in.CIDR))
	if err != nil {
		v.Add("cidr", "cidr_invalid", "Use CIDR notation, for example 10.99.1.0/24.")
	} else if pre.Masked() != pre {
		v.Add("cidr", "cidr_invalid", fmt.Sprintf("%s has host bits set. Did you mean %s?", in.CIDR, pre.Masked()))
	}
	if in.VLANID != nil && (*in.VLANID < 1 || *in.VLANID > 4094) {
		v.Add("vlan_id", "vlan_invalid", "A VLAN id is a number from 1 to 4094.")
	}
	var gw any
	if in.Gateway != nil && *in.Gateway != "" {
		a, gerr := netip.ParseAddr(*in.Gateway)
		if gerr != nil {
			v.Add("gateway", "ip_invalid", "The gateway is not a valid IP address.")
		} else if err == nil && !pre.Contains(a) {
			v.Add("gateway", "gateway_outside", "The gateway must be inside the subnet.")
		}
		gw = *in.Gateway
	}
	if !v.Empty() {
		return nil, v
	}
	var overlap string
	if err := s.pool.QueryRow(ctx, `SELECT cidr::text FROM subnets WHERE cidr && $1::cidr LIMIT 1`, pre.String()).Scan(&overlap); err == nil {
		return nil, apierr.Conflict("subnet_overlap", "The range overlaps another", fmt.Sprintf("%s overlaps %s.", pre, overlap))
	}
	id, _ := uuid.NewV7()
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO subnets (id, cidr, vlan_id, vlan_name, gateway) VALUES ($1,$2,$3,$4,$5)`, id, pre.String(), in.VLANID, strings.TrimSpace(in.VLANName), gw); err != nil {
		return nil, err
	}
	if err := s.record(ctx, tx, p, "subnet.created", "subnet", id.String(), pre.String(), map[string]any{"vlan": in.VLANID}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &Subnet{ID: id.String(), CIDR: pre.String(), VLANID: in.VLANID, VLANName: in.VLANName, Gateway: in.Gateway}, nil
}

// DeleteSubnet removes a subnet that no device address uses.
func (s *Service) DeleteSubnet(ctx context.Context, p *identity.Principal, id string) error {
	if err := requireAll(p, "node.write"); err != nil {
		return err
	}
	uid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	var cidr string
	var n int
	if err := s.pool.QueryRow(ctx, `SELECT s.cidr::text, (SELECT count(DISTINCT i.node_id) FROM node_ips i JOIN nodes n ON n.id=i.node_id AND n.archived_at IS NULL WHERE i.ip <<= s.cidr) FROM subnets s WHERE s.id=$1`, uid).Scan(&cidr, &n); err != nil {
		return apierr.NotFound
	}
	if n > 0 {
		return apierr.Conflict("subnet_in_use", "The subnet still has devices", fmt.Sprintf("%d devices still use this. Move them first.", n))
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `DELETE FROM subnets WHERE id=$1`, uid); err != nil {
		return err
	}
	if err := s.record(ctx, tx, p, "subnet.deleted", "subnet", id, cidr, nil); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ---------- node types ----------

// Types lists node types with how many nodes use each.
func (s *Service) Types(ctx context.Context) ([]NodeType, error) {
	rows, err := s.pool.Query(ctx, `SELECT t.id, t.label, t.icon, t.fields, t.builtin, count(n.id) FILTER (WHERE n.archived_at IS NULL) FROM node_types t LEFT JOIN nodes n ON n.type_id=t.id GROUP BY t.id ORDER BY t.builtin DESC, t.label`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []NodeType{}
	for rows.Next() {
		var t NodeType
		var raw []byte
		if err := rows.Scan(&t.ID, &t.Label, &t.Icon, &raw, &t.Builtin, &t.Nodes); err != nil {
			return nil, err
		}
		_ = json.Unmarshal(raw, &t.Fields)
		out = append(out, t)
	}
	return out, rows.Err()
}

var slugRe = regexp.MustCompile(`^[a-z][a-z0-9_]{1,30}$`)
var keyRe = regexp.MustCompile(`^[a-z][a-z0-9_]{0,30}$`)

func validateFields(fields []TypeField) *apierr.Validation {
	v := &apierr.Validation{}
	seen := map[string]bool{}
	for i, f := range fields {
		pre := fmt.Sprintf("fields[%d]", i)
		if !keyRe.MatchString(f.Key) {
			v.Add(pre+".key", "field_invalid", "A key is lower-case letters, digits and underscores, starting with a letter.")
		}
		if seen[f.Key] {
			v.Add(pre+".key", "field_duplicate", "This key is used twice.")
		}
		seen[f.Key] = true
		if strings.TrimSpace(f.Label) == "" {
			v.Add(pre+".label", "field_required", "Enter a label.")
		}
		switch f.Type {
		case "text", "number", "bool":
		case "select":
			if len(f.Options) == 0 {
				v.Add(pre+".options", "field_required", "A choice field needs at least one option.")
			}
		default:
			v.Add(pre+".type", "field_invalid", "The type is text, number, bool or select.")
		}
	}
	return v
}

// CreateType adds a custom node type.
func (s *Service) CreateType(ctx context.Context, p *identity.Principal, id, label, icon string, fields []TypeField) (*NodeType, error) {
	if err := requireAll(p, "node.write"); err != nil {
		return nil, err
	}
	v := validateFields(fields)
	if !slugRe.MatchString(id) {
		v.Add("id", "field_invalid", "The id is lower-case letters, digits and underscores, starting with a letter.")
	}
	if strings.TrimSpace(label) == "" {
		v.Add("label", "field_required", "Enter a label.")
	}
	if !v.Empty() {
		return nil, v
	}
	if icon == "" {
		icon = "other"
	}
	if fields == nil {
		fields = []TypeField{}
	}
	raw, _ := json.Marshal(fields)
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO node_types (id, label, icon, fields) VALUES ($1,$2,$3,$4)`, id, strings.TrimSpace(label), icon, raw); err != nil {
		if uniqueViolation(err) == "node_types_pkey" {
			return nil, apierr.Conflict("type_exists", "That type exists", "A device type with this id already exists.")
		}
		return nil, err
	}
	if err := s.record(ctx, tx, p, "type.created", "node_type", id, label, nil); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &NodeType{ID: id, Label: label, Icon: icon, Fields: fields}, nil
}

// UpdateTypeFields replaces the extra fields of a type. Existing values of removed fields stay in the nodes but are no longer shown.
func (s *Service) UpdateTypeFields(ctx context.Context, p *identity.Principal, id string, fields []TypeField) error {
	if err := requireAll(p, "node.write"); err != nil {
		return err
	}
	if v := validateFields(fields); !v.Empty() {
		return v
	}
	raw, _ := json.Marshal(fields)
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, `UPDATE node_types SET fields=$2 WHERE id=$1`, id, raw)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return apierr.NotFound
	}
	if err := s.record(ctx, tx, p, "type.updated", "node_type", id, id, map[string]any{"fields": len(fields)}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// DeleteType removes an unused custom type.
func (s *Service) DeleteType(ctx context.Context, p *identity.Principal, id string) error {
	if err := requireAll(p, "node.write"); err != nil {
		return err
	}
	var builtin bool
	var n int
	if err := s.pool.QueryRow(ctx, `SELECT builtin, (SELECT count(*) FROM nodes WHERE type_id=$1) FROM node_types WHERE id=$1`, id).Scan(&builtin, &n); err != nil {
		return apierr.NotFound
	}
	if builtin {
		return apierr.Conflict("type_builtin", "This type is built in", "Built-in types cannot be deleted.")
	}
	if n > 0 {
		return apierr.Conflict("type_in_use", "The type is in use", fmt.Sprintf("%d devices use this type. Change them first.", n))
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `DELETE FROM node_types WHERE id=$1`, id); err != nil {
		return err
	}
	if err := s.record(ctx, tx, p, "type.deleted", "node_type", id, id, nil); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ---------- saved views ----------

// Views lists the caller's saved views.
func (s *Service) Views(ctx context.Context, p *identity.Principal) ([]SavedView, error) {
	rows, err := s.pool.Query(ctx, `SELECT id, name, filters FROM saved_views WHERE user_id=$1 ORDER BY lower(name)`, p.UserID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SavedView{}
	for rows.Next() {
		var v SavedView
		var id uuid.UUID
		var raw []byte
		if err := rows.Scan(&id, &v.Name, &raw); err != nil {
			return nil, err
		}
		v.ID = id.String()
		_ = json.Unmarshal(raw, &v.Filters)
		v.IsDefault, _ = v.Filters[defaultKey].(bool)
		delete(v.Filters, defaultKey)
		out = append(out, v)
	}
	return out, rows.Err()
}

// CreateView saves the current filters under a name.
func (s *Service) CreateView(ctx context.Context, p *identity.Principal, name string, filters map[string]any, makeDefault bool) (*SavedView, error) {
	name = strings.TrimSpace(name)
	if n := len([]rune(name)); n == 0 || n > 60 {
		return nil, apierr.Field("name", "field_invalid", "The name must be 1 to 60 characters.")
	}
	delete(filters, defaultKey)
	raw, _ := json.Marshal(filters)
	id, _ := uuid.NewV7()
	if _, err := s.pool.Exec(ctx, `INSERT INTO saved_views (id, user_id, name, filters) VALUES ($1,$2,$3,$4)`, id, p.UserID, name, raw); err != nil {
		if uniqueViolation(err) != "" {
			return nil, apierr.Conflict("view_name_taken", "You already have a view with this name", "Choose another name.")
		}
		return nil, err
	}
	if makeDefault {
		if err := s.SetDefaultView(ctx, p, id.String()); err != nil {
			return nil, err
		}
	}
	return &SavedView{ID: id.String(), Name: name, Filters: filters, IsDefault: makeDefault}, nil
}

// defaultKey is the reserved key inside a stored view's filters that marks the person's default view.
const defaultKey = "_default"

// SetDefaultView makes one of the caller's views the one that opens first (and clears the mark on the others).
func (s *Service) SetDefaultView(ctx context.Context, p *identity.Principal, id string) error {
	uid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, `UPDATE saved_views SET filters = (filters - '`+defaultKey+`') || CASE WHEN id=$2 THEN '{"`+defaultKey+`":true}'::jsonb ELSE '{}'::jsonb END WHERE user_id=$1`, p.UserID, uid)
	if err != nil {
		return err
	}
	var found bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM saved_views WHERE id=$1 AND user_id=$2)`, uid, p.UserID).Scan(&found); err != nil || !found || tag.RowsAffected() == 0 {
		return apierr.NotFound
	}
	return tx.Commit(ctx)
}

// DeletePreview counts what deleting a node for good would remove, for the typed confirmation.
func (s *Service) DeletePreview(ctx context.Context, p *identity.Principal, id string) (any, error) {
	uid, err := uuid.Parse(id)
	if err != nil || !p.Can("node.delete") {
		return nil, apierr.NotFound
	}
	var out struct {
		Credentials int `json:"credentials"`
		Interfaces  int `json:"interfaces"`
		Services    int `json:"services"`
		History     int `json:"history"`
		Links       int `json:"links"`
	}
	var exists bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM nodes WHERE id=$1),
		(SELECT count(*) FROM credentials WHERE node_id=$1), (SELECT count(*) FROM interfaces WHERE node_id=$1), (SELECT count(*) FROM node_services WHERE node_id=$1),
		(SELECT count(*) FROM audit_events WHERE target_type='node' AND target_id=$2), (SELECT count(*) FROM links WHERE a_node=$1 OR b_node=$1)`, uid, id).
		Scan(&exists, &out.Credentials, &out.Interfaces, &out.Services, &out.History, &out.Links); err != nil {
		return nil, err
	}
	if !exists {
		return nil, apierr.NotFound
	}
	return &out, nil
}

// DeleteView removes one of the caller's views.
func (s *Service) DeleteView(ctx context.Context, p *identity.Principal, id string) error {
	uid, err := uuid.Parse(id)
	if err != nil {
		return apierr.NotFound
	}
	tag, err := s.pool.Exec(ctx, `DELETE FROM saved_views WHERE id=$1 AND user_id=$2`, uid, p.UserID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return apierr.NotFound
	}
	return nil
}

// ---------- summary ----------

// Summary counts nodes by status and zone.
func (s *Service) Summary(ctx context.Context, p *identity.Principal) (*Summary, error) {
	zones := visibleZones(p, "node.read")
	sum := &Summary{ByStatus: map[string]int{"online": 0, "degraded": 0, "offline": 0, "unknown": 0, "maintenance": 0}, ByZone: map[string]int{}}
	rows, err := s.pool.Query(ctx, `SELECT n.status, z.name, count(*) FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.archived_at IS NULL AND ($1::text[] IS NULL OR z.name = ANY($1)) GROUP BY 1,2`, zones)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var st, z string
		var c int
		if err := rows.Scan(&st, &z, &c); err != nil {
			return nil, err
		}
		sum.ByStatus[st] += c
		sum.ByZone[z] += c
		sum.Total += c
	}
	sum.Maintenance = sum.ByStatus["maintenance"]
	_ = s.pool.QueryRow(ctx, `SELECT count(*) FROM links WHERE NOT hidden`).Scan(&sum.Links)
	return sum, rows.Err()
}
