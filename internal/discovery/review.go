package discovery

import (
	"context"
	"encoding/json"
	"net/netip"
	"time"

	"github.com/google/uuid"

	"github.com/jooservices/network-management/internal/discovery/fingerprint"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apierr"
	"github.com/jooservices/network-management/internal/status"
)

// storedProbe remembers a one-address probe for a short time.
type storedProbe struct {
	candidateID string
	at          time.Time
}

const candCols = `c.id::text, c.ip, c.mac, c.name_guess, coalesce(z.name,'Unassigned'), c.tab, c.vendor_slug, c.series_slug, c.model_slug, c.platform_slug,
	c.vendor_name, c.series_name, c.model_name, c.platform_name, c.category, c.confidence, c.firmware, c.serial, c.evidence, c.observation,
	c.conflict_reason, coalesce(c.match_node_id::text,''), coalesce(c.run_id::text,''), c.first_seen_at, c.last_seen_at`

func scanCandidate(row interface{ Scan(...any) error }) (*Candidate, error) {
	c := &Candidate{}
	var ev, obs []byte
	if err := row.Scan(&c.ID, &c.IP, &c.MAC, &c.NameGuess, &c.Zone, &c.Tab, &c.Vendor, &c.Series, &c.Model, &c.Platform,
		&c.VendorName, &c.SeriesName, &c.ModelName, &c.PlatformName, &c.Category, &c.Confidence, &c.Firmware, &c.Serial, &ev, &obs,
		&c.ConflictReason, &c.MatchNodeID, &c.RunID, &c.FirstSeen, &c.LastSeen); err != nil {
		return nil, err
	}
	_ = json.Unmarshal(ev, &c.Evidence)
	_ = json.Unmarshal(obs, &c.Observation)
	if c.Evidence == nil {
		c.Evidence = []fingerprint.Evidence{}
	}
	return c, nil
}

func (s *Service) loadCandidate(ctx context.Context, p *identity.Principal, id string, perm string) (*Candidate, error) {
	uid, err := uuid.Parse(id)
	if err != nil {
		return nil, apierr.NotFound
	}
	c, err := scanCandidate(s.pool.QueryRow(ctx, `SELECT `+candCols+` FROM discovery_candidates c LEFT JOIN zones z ON z.id=c.zone_id WHERE c.id=$1`, uid))
	if err != nil {
		return nil, apierr.NotFound
	}
	return c, s.allow(p, c.Zone, perm)
}

// ListCandidates returns the review queue the caller may see, newest first; tab narrows it (unrecognised, suggested, conflicts, ignored).
func (s *Service) ListCandidates(ctx context.Context, p *identity.Principal, tab string, limit, offset int) ([]Candidate, map[string]int, error) {
	if limit <= 0 || limit > 500 {
		limit = 50
	}
	rows, err := s.pool.Query(ctx, `SELECT `+candCols+` FROM discovery_candidates c LEFT JOIN zones z ON z.id=c.zone_id WHERE ($1 = '' OR c.tab=$1) ORDER BY c.last_seen_at DESC, c.ip`, tab)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	out := []Candidate{}
	counts := map[string]int{"unrecognised": 0, "suggested": 0, "conflicts": 0, "ignored": 0}
	skipped := 0
	for rows.Next() {
		c, err := scanCandidate(rows)
		if err != nil {
			return nil, nil, err
		}
		if !p.CanIn("discovery.read", c.Zone) {
			continue
		}
		counts[c.Tab]++
		if skipped < offset {
			skipped++
			continue
		}
		if len(out) < limit {
			out = append(out, *c)
		}
	}
	return out, counts, rows.Err()
}

func (c *Candidate) host() foundHost {
	h := foundHost{IP: c.IP, MAC: c.MAC, Obs: c.Observation, Alive: true}
	h.Obs.IP, h.Obs.MAC = c.IP, c.MAC
	return h
}

func (c *Candidate) ident() *fingerprint.Identity {
	return &fingerprint.Identity{Vendor: c.Vendor, Series: c.Series, Model: c.Model, Platform: c.Platform, VendorName: c.VendorName, SeriesName: c.SeriesName,
		ModelName: c.ModelName, PlatformName: c.PlatformName, Category: c.Category, Confidence: c.Confidence, Firmware: c.Firmware, Serial: c.Serial}
}

// AcceptInput lets the reviewer correct the proposal.
type AcceptInput struct {
	Name *string `json:"name"`
	Type *string `json:"type"`
	Zone *string `json:"zone"`
}

// Accept adds the candidate to the inventory as a new device (the identity it proposes is applied).
func (s *Service) Accept(ctx context.Context, p *identity.Principal, id string, in AcceptInput) (*inventory.Node, error) {
	c, err := s.loadCandidate(ctx, p, id, "discovery.review")
	if err != nil {
		return nil, err
	}
	if c.Tab == "ignored" {
		return nil, apierr.Conflict("candidate_ignored", "This host is ignored", "Stop ignoring it first.")
	}
	zone := c.Zone
	if in.Zone != nil && *in.Zone != "" {
		zone = *in.Zone
	}
	if !p.CanIn("discovery.review", zone) {
		return nil, apierr.Forbidden
	}
	name := c.NameGuess
	if in.Name != nil && *in.Name != "" {
		name = *in.Name
	}
	typ := nodeTypeFor(c.Category)
	if in.Type != nil && *in.Type != "" {
		typ = *in.Type
	}
	h := c.host()
	n, err := s.writeNode(ctx, p, inventory.SourceDiscovery, "", zone, name, typ, c.ident(), h, true, true, nil)
	if err != nil {
		return nil, err
	}
	if err := s.attachObserved(ctx, n.ID, h, true); err != nil {
		return nil, err
	}
	if err := s.clearCandidate(ctx, c.IP); err != nil {
		return nil, err
	}
	_ = s.record(ctx, s.pool, p, "discovery.candidate.accepted", "node", n.ID, n.Name, map[string]any{"ip": c.IP})
	return s.inv.Get(ctx, p, n.ID)
}

// MergeInto adds what was found to an existing device instead of creating a new one.
func (s *Service) MergeInto(ctx context.Context, p *identity.Principal, id, nodeID string) (*inventory.Node, error) {
	c, err := s.loadCandidate(ctx, p, id, "discovery.review")
	if err != nil {
		return nil, err
	}
	target, err := s.inv.Get(ctx, p, nodeID)
	if err != nil {
		return nil, apierr.Field("node_id", "unknown", "No such device.")
	}
	locked, archived, err := s.nodeFlags(ctx, nodeID)
	if err != nil {
		return nil, err
	}
	if archived {
		return nil, apierr.Conflict("node_archived", "The device is archived", "Restore it before merging into it.")
	}
	h := c.host()
	if _, err := s.writeNode(ctx, p, inventory.SourceDiscovery, nodeID, target.Zone, "", "", c.ident(), h, !locked, false, nil); err != nil {
		return nil, err
	}
	if err := s.attachObserved(ctx, nodeID, h, true); err != nil {
		return nil, err
	}
	if err := s.clearCandidate(ctx, c.IP); err != nil {
		return nil, err
	}
	_ = s.record(ctx, s.pool, p, "discovery.candidate.merged", "node", nodeID, target.Name, map[string]any{"ip": c.IP})
	return s.inv.Get(ctx, p, nodeID)
}

// Ignore keeps a host out of the queue for good, by address (default) or by MAC.
func (s *Service) Ignore(ctx context.Context, p *identity.Principal, id, by string) (*Candidate, error) {
	c, err := s.loadCandidate(ctx, p, id, "discovery.review")
	if err != nil {
		return nil, err
	}
	kind, value := "ip", c.IP
	if by == "mac" && c.MAC != "" {
		kind, value = "mac", c.MAC
	} else if by != "" && by != "ip" && by != "mac" {
		return nil, apierr.Field("by", "invalid", "Choose ip or mac.")
	}
	if _, err := s.pool.Exec(ctx, `INSERT INTO discovery_ignores (id, kind, value) VALUES ($1,$2,$3) ON CONFLICT (kind, value) DO NOTHING`, uuid.Must(uuid.NewV7()), kind, value); err != nil {
		return nil, err
	}
	if _, err := s.pool.Exec(ctx, `UPDATE discovery_candidates SET tab='ignored' WHERE id::text=$1`, id); err != nil {
		return nil, err
	}
	_ = s.record(ctx, s.pool, p, "discovery.candidate.ignored", "discovery_candidate", id, c.IP, map[string]any{"by": kind})
	c.Tab = "ignored"
	return c, nil
}

// Unignore lifts the ignore rules (by IP and by MAC) that cover the candidate and puts it back on the tab its evidence belongs to.
func (s *Service) Unignore(ctx context.Context, p *identity.Principal, id string) (*Candidate, error) {
	c, err := s.loadCandidate(ctx, p, id, "discovery.review")
	if err != nil {
		return nil, err
	}
	if c.Tab != "ignored" {
		return nil, apierr.New(409, "not_ignored", "This host is not ignored", "Reload the review queue.")
	}
	if _, err := s.pool.Exec(ctx, `DELETE FROM discovery_ignores WHERE (kind='ip' AND value=$1) OR (kind='mac' AND $2<>'' AND value=$2)`, c.IP, c.MAC); err != nil {
		return nil, err
	}
	tab := "unrecognised"
	switch {
	case c.ConflictReason != "":
		tab = "conflicts"
	case c.Model != "" || c.Vendor != "":
		tab = "suggested"
	}
	if _, err := s.pool.Exec(ctx, `UPDATE discovery_candidates SET tab=$2 WHERE id::text=$1`, id, tab); err != nil {
		return nil, err
	}
	_ = s.record(ctx, s.pool, p, "discovery.candidate.unignored", "discovery_candidate", id, c.IP, nil)
	c.Tab = tab
	return c, nil
}

// Probe identifies one address right now (add by IP). The result lands in the review queue; Accept adds it.
func (s *Service) Probe(ctx context.Context, p *identity.Principal, ip, zone string) (*Candidate, error) {
	addr, err := netip.ParseAddr(ip)
	if err != nil || !addr.Is4() {
		return nil, apierr.Field("ip", "invalid", "Enter an IPv4 address.")
	}
	if zone == "" {
		zone = "Unassigned"
	}
	_, canon, err := s.zoneByName(ctx, zone)
	if err != nil {
		return nil, apierr.Field("zone", "unknown", "No such zone.")
	}
	if !p.CanIn("discovery.run", canon) {
		return nil, apierr.Forbidden
	}
	prober := s.proberFor(2 * time.Second)
	h := foundHost{IP: ip}
	if r := prober.Probe(ctx, status.Probe{Kind: "icmp", Addr: ip}); r.OK {
		h.Alive, h.RTT = true, r.Latency
		h.Methods = append(h.Methods, "icmp")
	}
	for _, port := range DefaultPorts {
		if r := prober.Probe(ctx, status.Probe{Kind: "tcp", Addr: ip, Port: port}); r.OK {
			h.Alive = true
			h.OpenPorts = append(h.OpenPorts, port)
		}
	}
	if !h.Alive {
		return nil, apierr.New(422, "host_unreachable", "Nothing answered at that address", "Check the address and that the device is on.")
	}
	if rows, err := s.neighbours.Table(ctx); err == nil {
		for _, n := range rows {
			if n.IP == ip {
				h.MAC = n.MAC
			}
		}
	}
	if o, err := s.observer.Observe(ctx, ip); err == nil {
		h.Obs = o
	}
	h.Obs.OpenPorts = h.OpenPorts
	rules, hints, auto, review, unknown, _, _, err := s.scanInputs(ctx)
	if err != nil {
		return nil, err
	}
	t := blankTarget()
	t.Zone = canon
	if _, _, err := s.mergeHost(ctx, p, "", t, h, rules, hints, auto, review, unknown, true); err != nil {
		return nil, err
	}
	var id string
	if err := s.pool.QueryRow(ctx, `SELECT id::text FROM discovery_candidates WHERE ip=$1`, ip).Scan(&id); err != nil {
		return nil, apierr.NotFound
	}
	s.probesMu.Lock()
	s.probes[id] = storedProbe{candidateID: id, at: s.now()}
	s.probesMu.Unlock()
	return s.loadCandidate(ctx, p, id, "discovery.read")
}
