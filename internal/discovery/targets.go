package discovery

import (
	"context"
	"encoding/json"
	"net/netip"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
)

const targetCols = `t.id::text, t.name, t.zone_id::text, z.name, t.cidrs, t.excludes, t.methods, t.tcp_ports,
	t.credential_profile_ids, t.schedule_kind, t.every_minutes, t.cron, t.enabled, t.max_concurrent,
	t.packets_per_second, t.timeout_ms, t.icmp_retries, t.next_run_at, t.version`

func scanTarget(row pgx.Row) (*Target, error) {
	t := &Target{}
	var raw []byte
	var every *int
	err := row.Scan(&t.ID, &t.Name, &t.ZoneID, &t.Zone, &t.CIDRs, &t.Excludes, &raw, &t.TCPPorts,
		&t.CredentialProfileIDs, &t.ScheduleKind, &every, &t.Cron, &t.Enabled, &t.MaxConcurrent,
		&t.PacketsPerSecond, &t.TimeoutMS, &t.ICMPRetries, &t.NextRunAt, &t.Version)
	if err != nil {
		return nil, err
	}
	if every != nil {
		t.EveryMinutes = *every
	}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &t.Methods)
	}
	t.CIDRs = strSlice(t.CIDRs)
	t.Excludes = strSlice(t.Excludes)
	t.TCPPorts = intSlice(t.TCPPorts)
	t.CredentialProfileIDs = strSlice(t.CredentialProfileIDs)
	return t, nil
}

func strSlice(v []string) []string {
	if v == nil {
		return []string{}
	}
	return v
}

func intSlice(v []int) []int {
	if v == nil {
		return []int{}
	}
	return v
}

func (s *Service) loadTarget(ctx context.Context, id string) (*Target, error) {
	if _, err := uuid.Parse(id); err != nil {
		return nil, apierr.NotFound
	}
	t, err := scanTarget(s.pool.QueryRow(ctx, `SELECT `+targetCols+` FROM discovery_targets t JOIN zones z ON z.id=t.zone_id WHERE t.id=$1`, id))
	if isNoRows(err) {
		return nil, apierr.NotFound
	}
	return t, err
}

// A target the caller cannot read is hidden. A target they can read but not change is forbidden.
func (s *Service) allow(p *identity.Principal, zone, perm string) error {
	if p == nil || !p.CanIn("discovery.read", zone) {
		return apierr.NotFound
	}
	if perm != "" && perm != "discovery.read" && !p.CanIn(perm, zone) {
		return apierr.Forbidden
	}
	return nil
}

// ListTargets returns the targets the caller may read.
func (s *Service) ListTargets(ctx context.Context, p *identity.Principal) ([]Target, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+targetCols+` FROM discovery_targets t JOIN zones z ON z.id=t.zone_id ORDER BY lower(t.name)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Target{}
	for rows.Next() {
		t, err := scanTarget(rows)
		if err != nil {
			return nil, err
		}
		if p != nil && p.CanIn("discovery.read", t.Zone) {
			out = append(out, *t)
		}
	}
	return out, rows.Err()
}

// GetTarget returns one target, or NotFound when it is outside the caller's zones.
func (s *Service) GetTarget(ctx context.Context, p *identity.Principal, id string) (*Target, error) {
	t, err := s.loadTarget(ctx, id)
	if err != nil {
		return nil, err
	}
	if err := s.allow(p, t.Zone, "discovery.read"); err != nil {
		return nil, err
	}
	return t, nil
}

func (s *Service) zoneByName(ctx context.Context, name string) (id, canon string, err error) {
	if strings.TrimSpace(name) == "" {
		name = "Unassigned"
	}
	err = s.pool.QueryRow(ctx, `SELECT id::text, name FROM zones WHERE lower(name)=lower($1)`, name).Scan(&id, &canon)
	if isNoRows(err) {
		return "", "", apierr.Field("zone", "zone_unknown", "That zone does not exist. Create it first.")
	}
	return id, canon, err
}

func blankTarget() *Target {
	return &Target{
		Methods: defaultMethods(), ScheduleKind: "interval", EveryMinutes: 360, Enabled: true,
		MaxConcurrent: 64, PacketsPerSecond: 200, TimeoutMS: 2000, ICMPRetries: 1,
		CIDRs: []string{}, Excludes: []string{}, TCPPorts: []int{}, CredentialProfileIDs: []string{},
	}
}

func (s *Service) applyTarget(ctx context.Context, cur *Target, in TargetInput, create bool) (*Target, error) {
	t := *cur
	v := &apierr.Validation{}
	if in.Name != nil {
		t.Name = strings.TrimSpace(*in.Name)
	}
	if create && strings.TrimSpace(t.Name) == "" {
		v.Add("name", "field_required", "Enter a name.")
	}
	if t.Name != "" && (len([]rune(t.Name)) < 1 || len([]rune(t.Name)) > 100) {
		v.Add("name", "field_invalid", "The name must be 1 to 100 characters.")
	}
	if in.Zone != nil || create {
		zone := t.Zone
		if in.Zone != nil {
			zone = *in.Zone
		}
		id, canon, err := s.zoneByName(ctx, zone)
		if err != nil {
			if _, ok := err.(*apierr.Validation); ok {
				v.Add("zone", "zone_unknown", "That zone does not exist. Create it first.")
			} else {
				return nil, err
			}
		} else {
			t.ZoneID, t.Zone = id, canon
		}
	}
	if in.CIDRs != nil || create {
		cidrs := t.CIDRs
		if in.CIDRs != nil {
			cidrs = *in.CIDRs
		}
		norm, err := normaliseNets(cidrs, true)
		if err != nil {
			v.Add("cidrs", "cidr_invalid", err.Error())
		} else if len(norm) == 0 {
			v.Add("cidrs", "field_required", "Enter at least one network.")
		} else {
			t.CIDRs = norm
		}
	}
	if in.Excludes != nil || create {
		ex := t.Excludes
		if in.Excludes != nil {
			ex = *in.Excludes
		}
		norm, err := normaliseNets(ex, false)
		if err != nil {
			v.Add("excludes", "cidr_invalid", err.Error())
		} else {
			t.Excludes = norm
		}
	}
	if in.Methods != nil {
		t.Methods = *in.Methods
	}
	if !t.Methods.ICMP && !t.Methods.ARP && !t.Methods.TCP && !t.Methods.SNMP && !t.Methods.HTTP && !t.Methods.SSH {
		v.Add("methods", "field_invalid", "Enable at least one discovery method.")
	}
	if in.TCPPorts != nil || create {
		ports := t.TCPPorts
		if in.TCPPorts != nil {
			ports = *in.TCPPorts
		}
		seen := map[int]bool{}
		clean := make([]int, 0, len(ports))
		for _, p := range ports {
			if p < 1 || p > 65535 {
				v.Add("tcp_ports", "port_invalid", "A port is a number from 1 to 65535.")
				break
			}
			if seen[p] {
				continue
			}
			seen[p] = true
			clean = append(clean, p)
		}
		t.TCPPorts = clean
	}
	if in.CredentialProfileIDs != nil || create {
		ids := t.CredentialProfileIDs
		if in.CredentialProfileIDs != nil {
			ids = *in.CredentialProfileIDs
		}
		clean := make([]string, 0, len(ids))
		seen := map[string]bool{}
		for _, id := range ids {
			id = strings.TrimSpace(id)
			if id == "" || seen[id] {
				continue
			}
			if len(id) > 100 {
				v.Add("credential_profile_ids", "field_invalid", "A credential profile id is at most 100 characters.")
				break
			}
			seen[id] = true
			clean = append(clean, id)
		}
		t.CredentialProfileIDs = clean
	}
	if in.ScheduleKind != nil {
		t.ScheduleKind = strings.TrimSpace(*in.ScheduleKind)
	}
	if t.ScheduleKind != "interval" && t.ScheduleKind != "cron" {
		v.Add("schedule_kind", "field_invalid", "The schedule is interval or cron.")
	}
	if in.EveryMinutes != nil {
		t.EveryMinutes = *in.EveryMinutes
	}
	if in.Cron != nil {
		t.Cron = strings.TrimSpace(*in.Cron)
	}
	if t.ScheduleKind == "interval" {
		t.Cron = ""
		if t.EveryMinutes < 5 || t.EveryMinutes > 10080 {
			v.Add("every_minutes", "field_invalid", "The interval is from 5 minutes to 7 days (10080 minutes).")
		}
	} else if _, err := parseCron(t.Cron); err != nil {
		v.Add("cron", "cron_invalid", "Use five fields: minute hour day-of-month month day-of-week.")
	} else {
		t.EveryMinutes = 0
	}
	if in.Enabled != nil {
		t.Enabled = *in.Enabled
	}
	if in.MaxConcurrent != nil {
		t.MaxConcurrent = *in.MaxConcurrent
	}
	if t.MaxConcurrent < 1 || t.MaxConcurrent > 256 {
		v.Add("max_concurrent", "field_invalid", "Concurrent probes are from 1 to 256.")
	}
	if in.PacketsPerSecond != nil {
		t.PacketsPerSecond = *in.PacketsPerSecond
	}
	if t.PacketsPerSecond < 1 || t.PacketsPerSecond > 1000 {
		v.Add("packets_per_second", "field_invalid", "Packets per second are from 1 to 1000.")
	}
	if in.TimeoutMS != nil {
		t.TimeoutMS = *in.TimeoutMS
	}
	if t.TimeoutMS < 500 || t.TimeoutMS > 30000 {
		v.Add("timeout_ms", "field_invalid", "The per-host timeout is from 0.5 to 30 seconds.")
	}
	if in.ICMPRetries != nil {
		t.ICMPRetries = *in.ICMPRetries
	}
	if t.ICMPRetries < 0 || t.ICMPRetries > 5 {
		v.Add("icmp_retries", "field_invalid", "ICMP retries are from 0 to 5.")
	}
	if !v.Empty() {
		return nil, v
	}
	if _, err := addresses(t.CIDRs, t.Excludes); err != nil {
		return nil, apierr.Field("cidrs", "cidr_invalid", err.Error())
	}
	return &t, nil
}

// normaliseNets parses and canonicalises a list. strict rejects IPv4 prefixes shorter than /16; excludes do not.
func normaliseNets(in []string, strict bool) ([]string, error) {
	out := make([]string, 0, len(in))
	seen := map[string]bool{}
	for _, raw := range in {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		p, err := parseNet(raw)
		if err != nil && !strict {
			// An exclude may be a single address or any prefix, including ones shorter than /16.
			if strings.Contains(raw, "/") {
				p, err = netip.ParsePrefix(raw)
			}
		}
		if err != nil {
			return nil, err
		}
		p = p.Masked()
		if p.Addr().Is4() && strict && p.Bits() < 16 {
			return nil, errPrefix
		}
		if p.Addr().Is6() && p.Bits() != 128 {
			return nil, errV6
		}
		c := canonical(p)
		if seen[c] {
			continue
		}
		seen[c] = true
		out = append(out, c)
	}
	return out, nil
}

var (
	errPrefix = errString("use a prefix of /16 or longer")
	errV6     = errString("IPv6 is limited to single addresses in this version")
)

type errString string

func (e errString) Error() string { return string(e) }

func (s *Service) scheduleNext(ctx context.Context, from time.Time, t *Target) (*time.Time, error) {
	if t == nil || !t.Enabled {
		return nil, nil
	}
	if t.ScheduleKind == "cron" {
		nxt, err := nextCron(t.Cron, from, s.orgLoc(ctx))
		if err != nil {
			return nil, apierr.Field("cron", "cron_invalid", "That cron expression does not match in the next year.")
		}
		return &nxt, nil
	}
	every := t.EveryMinutes
	if every <= 0 {
		every = 360
	}
	nxt := from.Add(time.Duration(every) * time.Minute).UTC()
	return &nxt, nil
}

// CreateTarget stores a scan target. The first scheduled run is one interval from now, not immediate.
func (s *Service) CreateTarget(ctx context.Context, p *identity.Principal, in TargetInput) (*Target, error) {
	t, err := s.applyTarget(ctx, blankTarget(), in, true)
	if err != nil {
		return nil, err
	}
	if p == nil || !p.CanIn("discovery.manage", t.Zone) {
		return nil, apierr.Forbidden
	}
	nxt, err := s.scheduleNext(ctx, s.now(), t)
	if err != nil {
		return nil, err
	}
	t.NextRunAt = nxt
	id, err := uuid.NewV7()
	if err != nil {
		return nil, err
	}
	methods, _ := json.Marshal(t.Methods)
	var every any
	if t.ScheduleKind == "interval" {
		every = t.EveryMinutes
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	_, err = tx.Exec(ctx, `INSERT INTO discovery_targets (id, name, zone_id, cidrs, excludes, methods, tcp_ports, credential_profile_ids,
		schedule_kind, every_minutes, cron, enabled, max_concurrent, packets_per_second, timeout_ms, icmp_retries, next_run_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
		id, t.Name, t.ZoneID, t.CIDRs, t.Excludes, methods, t.TCPPorts, t.CredentialProfileIDs,
		t.ScheduleKind, every, t.Cron, t.Enabled, t.MaxConcurrent, t.PacketsPerSecond, t.TimeoutMS, t.ICMPRetries, t.NextRunAt)
	if c := uniqueViolation(err); c == "discovery_targets_name_idx" {
		return nil, apierr.Conflict("target_name_taken", "That name is taken", "A scan target with this name already exists.")
	}
	if err != nil {
		return nil, err
	}
	if err := s.record(ctx, tx, p, "discovery.target.created", "discovery_target", id.String(), t.Name, map[string]any{"zone": t.Zone, "cidrs": t.CIDRs}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.loadTarget(ctx, id.String())
}

// UpdateTarget patches a target. version is the If-Match value.
func (s *Service) UpdateTarget(ctx context.Context, p *identity.Principal, id string, in TargetInput, version int, matchSent bool) (*Target, error) {
	cur, err := s.loadTarget(ctx, id)
	if err != nil {
		return nil, err
	}
	if err := s.allow(p, cur.Zone, "discovery.manage"); err != nil {
		return nil, err
	}
	if !matchSent {
		return nil, apierr.PreconditionRequired
	}
	if version != cur.Version {
		return nil, apierr.PreconditionFailed
	}
	t, err := s.applyTarget(ctx, cur, in, false)
	if err != nil {
		return nil, err
	}
	if !p.CanIn("discovery.manage", t.Zone) {
		return nil, apierr.Forbidden
	}
	scheduleChanged := in.ScheduleKind != nil || in.EveryMinutes != nil || in.Cron != nil || in.Enabled != nil
	if scheduleChanged {
		nxt, err := s.scheduleNext(ctx, s.now(), t)
		if err != nil {
			return nil, err
		}
		t.NextRunAt = nxt
	}
	methods, _ := json.Marshal(t.Methods)
	var every any
	if t.ScheduleKind == "interval" {
		every = t.EveryMinutes
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx, `UPDATE discovery_targets SET name=$2, zone_id=$3, cidrs=$4, excludes=$5, methods=$6, tcp_ports=$7,
		credential_profile_ids=$8, schedule_kind=$9, every_minutes=$10, cron=$11, enabled=$12, max_concurrent=$13,
		packets_per_second=$14, timeout_ms=$15, icmp_retries=$16, next_run_at=$17, version=version+1, updated_at=now()
		WHERE id=$1 AND version=$18`,
		id, t.Name, t.ZoneID, t.CIDRs, t.Excludes, methods, t.TCPPorts, t.CredentialProfileIDs,
		t.ScheduleKind, every, t.Cron, t.Enabled, t.MaxConcurrent, t.PacketsPerSecond, t.TimeoutMS, t.ICMPRetries, t.NextRunAt, version)
	if c := uniqueViolation(err); c == "discovery_targets_name_idx" {
		return nil, apierr.Conflict("target_name_taken", "That name is taken", "A scan target with this name already exists.")
	}
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, apierr.PreconditionFailed
	}
	if err := s.record(ctx, tx, p, "discovery.target.updated", "discovery_target", id, t.Name, map[string]any{"zone": t.Zone}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return s.loadTarget(ctx, id)
}

// DeleteTarget removes a target that has no scan running.
func (s *Service) DeleteTarget(ctx context.Context, p *identity.Principal, id string) error {
	t, err := s.loadTarget(ctx, id)
	if err != nil {
		return err
	}
	if err := s.allow(p, t.Zone, "discovery.manage"); err != nil {
		return err
	}
	var active bool
	if err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM discovery_runs WHERE target_id=$1 AND state IN ('queued','running'))`, id).Scan(&active); err != nil {
		return err
	}
	if active {
		return apierr.Conflict("run_in_progress", "A scan is already running", "Cancel the running scan before deleting this target.")
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `DELETE FROM discovery_targets WHERE id=$1`, id); err != nil {
		return err
	}
	if err := s.record(ctx, tx, p, "discovery.target.deleted", "discovery_target", id, t.Name, map[string]any{"zone": t.Zone}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Suggestions lists local interface networks and inventory subnets that no target covers yet.
func (s *Service) Suggestions(ctx context.Context, _ *identity.Principal) ([]Suggestion, error) {
	rows, err := s.pool.Query(ctx, `SELECT cidrs FROM discovery_targets`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var covered []netip.Prefix
	for rows.Next() {
		var cidrs []string
		if err := rows.Scan(&cidrs); err != nil {
			return nil, err
		}
		for _, c := range cidrs {
			p, err := parseNet(c)
			if err == nil {
				covered = append(covered, p)
			}
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	out := []Suggestion{}
	add := func(cidr, source, name string) {
		p, err := netip.ParsePrefix(cidr)
		if err != nil {
			if a, aerr := netip.ParseAddr(cidr); aerr == nil {
				bits := 32
				if a.Is6() {
					bits = 128
				}
				p = netip.PrefixFrom(a, bits)
			} else {
				return
			}
		}
		p = p.Masked()
		if p.Addr().Is4() && p.Bits() < 16 {
			return
		}
		for _, c := range covered {
			if covers(c, p) {
				return
			}
		}
		key := p.String()
		if seen[key] {
			return
		}
		seen[key] = true
		out = append(out, Suggestion{CIDR: key, Source: source, Name: name})
	}
	for _, c := range LocalV4CIDRs() {
		add(c, "interface", "")
	}
	subs, err := s.inv.Subnets(ctx)
	if err != nil {
		return nil, err
	}
	for _, sub := range subs {
		name := sub.VLANName
		if sub.VLANID != nil && name == "" {
			name = "VLAN"
		}
		add(sub.CIDR, "inventory", name)
	}
	return out, nil
}
