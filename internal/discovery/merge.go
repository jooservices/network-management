package discovery

import (
	"context"
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/jooservices/network-management/internal/discovery/fingerprint"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apierr"
)

// nodeHit is one inventory node that matched an observation.
type nodeHit struct {
	ID, Name, Zone string
	Archived       bool
}

func nodeTypeFor(category string) string {
	switch category {
	case "router", "firewall":
		return "router"
	case "switch", "ap", "nas", "hypervisor", "server", "ups", "printer", "workstation", "vm":
		return category
	default:
		return "other" // mini-pc, iot and anything else have no node type of their own
	}
}

func nameGuess(h foundHost, id *fingerprint.Identity) string {
	if n := strings.TrimSpace(h.Obs.SysName); n != "" {
		return n
	}
	if id != nil && strings.TrimSpace(id.ModelName) != "" {
		return id.ModelName
	}
	return h.IP
}

func trimRunes(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n])
}

func ptr(s string) *string { return &s }

// mergeHost matches one alive host and writes the outcome. forceQueue keeps a new host in the review queue
// even when its confidence would auto-accept (a pasted list of addresses).
func (s *Service) mergeHost(ctx context.Context, p *identity.Principal, runID string, t *Target, h foundHost, rules []fingerprint.Rule, hints []fingerprint.Hint, auto, review int, autoUnknown, forceQueue bool) (outcome, tab string, err error) {
	if p == nil { // a scheduled scan acts as the system
		p = systemPrincipal()
	}
	h.MAC = normalMAC(h.MAC)
	h.Obs.MAC = h.MAC
	h.Obs.IP = h.IP
	ignored, err := s.isIgnored(ctx, h.IP, h.MAC)
	if err != nil {
		return "", "", err
	}
	fp := fingerprint.Evaluate(h.Obs, rules, hints)
	ident := fingerprint.Identity{}
	if fp.Best != nil {
		ident = *fp.Best
	}
	if ident.Serial == "" {
		ident.Serial = strings.TrimSpace(h.Obs.Serial)
	}
	if ident.Firmware == "" {
		ident.Firmware = strings.TrimSpace(h.Obs.Firmware)
	}
	if ignored {
		cand := s.candidateFrom(t, h, &ident, "ignored", "", "")
		if err := s.saveCandidate(ctx, p, cand, false); err != nil {
			return "", "", err
		}
		if err := s.saveOutcome(ctx, runID, h, "ignored", "", "", outcomeDetail(h, &ident, "ignored")); err != nil {
			return "", "", err
		}
		return "ignored", "ignored", nil
	}
	serialHits, macHits, ipHits, err := s.matchHost(ctx, h, &ident)
	if err != nil {
		return s.failHost(ctx, runID, h, &ident, "merge_failed")
	}
	reason, matched, moveFrom := decideMatch(serialHits, macHits, ipHits)
	// An address that already belongs to a different MAC is not moved. The new host waits for review.
	if reason == "" && matched != nil && len(serialHits) == 0 && len(macHits) == 0 && h.MAC != "" {
		macs, merr := s.nodeMACs(ctx, matched.ID)
		if merr != nil {
			return s.failHost(ctx, runID, h, &ident, "merge_failed")
		}
		for _, m := range macs {
			if m != "" && m != h.MAC {
				reason = "IP belongs to a device with a different MAC"
				matched = nil
				moveFrom = ""
				break
			}
		}
	}
	matchConflict := reason != ""
	if matched != nil && matched.Archived {
		matchConflict = true
		moveFrom = ""
		reason = "Matches archived node " + matched.Name
	}
	if fp.Conflict && reason == "" {
		reason = "Two identities both score 50 or more"
	}
	apply := !matchConflict && !fp.Conflict && ident.Model != "" && ident.Confidence >= auto && !forceQueue
	tab = "unrecognised"
	if matchConflict || fp.Conflict {
		tab = "conflicts"
	} else if ident.Model != "" && ident.Confidence >= review {
		tab = "suggested"
	}
	if forceQueue || matchConflict || (matched == nil && !apply && !(autoUnknown && !fp.Conflict)) {
		nodeID := ""
		if matched != nil {
			nodeID = matched.ID
		}
		cand := s.candidateFrom(t, h, &ident, tab, reason, nodeID)
		cand.RunID = runID
		if err := s.saveCandidate(ctx, p, cand, false); err != nil {
			return "", "", err
		}
		if err := s.saveOutcome(ctx, runID, h, "queued", "", "", outcomeDetail(h, &ident, tab)); err != nil {
			return "", "", err
		}
		return "queued", tab, nil
	}

	var nodeID, nodeName string
	if matched != nil {
		locked, archived, err := s.nodeFlags(ctx, matched.ID)
		if err != nil {
			return s.failHost(ctx, runID, h, &ident, "merge_failed")
		}
		if archived {
			cand := s.candidateFrom(t, h, &ident, "conflicts", "Matches archived node "+matched.Name, matched.ID)
			if err := s.saveCandidate(ctx, p, cand, false); err != nil {
				return "", "", err
			}
			if err := s.saveOutcome(ctx, runID, h, "queued", "", "", outcomeDetail(h, &ident, "conflicts")); err != nil {
				return "", "", err
			}
			return "queued", "conflicts", nil
		}
		writeID := apply && !locked
		suggest := !writeID && ident.Model != "" && (ident.Confidence >= review || locked || fp.Conflict)
		if moveFrom != "" && moveFrom != matched.ID {
			_ = s.closeIP(ctx, moveFrom, h.IP)
		}
		n, err := s.writeNode(ctx, p, inventory.SourceDiscovery, matched.ID, t.Zone, "", "", &ident, h, writeID, false, nil)
		if err != nil {
			if s.log != nil {
				s.log.Warn("discovery update failed", "ip", h.IP, "error", err.Error())
			}
			return s.failHost(ctx, runID, h, &ident, "merge_failed")
		}
		nodeID, nodeName = n.ID, n.Name
		if err := s.attachObserved(ctx, nodeID, h, true); err != nil {
			return s.failHost(ctx, runID, h, &ident, "merge_failed")
		}
		_ = s.stampNode(ctx, nodeID, runID)
		if suggest || fp.Conflict {
			stab := tab
			if fp.Conflict {
				stab = "conflicts"
			} else {
				stab = "suggested"
			}
			cand := s.candidateFrom(t, h, &ident, stab, reason, nodeID)
			cand.RunID = runID
			if err := s.saveCandidate(ctx, p, cand, false); err != nil {
				return "", "", err
			}
		} else if err := s.clearCandidate(ctx, h.IP); err != nil {
			return "", "", err
		}
		if err := s.saveOutcome(ctx, runID, h, "updated", "", nodeID, outcomeDetail(h, &ident, "")); err != nil {
			return "", "", err
		}
		return "updated", "", nil
	}

	writeID := apply
	typ := nodeTypeFor(ident.Category)
	guess := nameGuess(h, &ident)
	if !writeID {
		typ = "other"
		if ident.Vendor != "" && ident.Category != "" {
			typ = nodeTypeFor(ident.Category)
		}
		if n := strings.TrimSpace(h.Obs.SysName); n != "" {
			guess = n
		} else {
			guess = h.IP
		}
	}
	n, err := s.writeNode(ctx, p, inventory.SourceDiscovery, "", t.Zone, guess, typ, &ident, h, writeID, true, nil)
	if err != nil {
		if s.log != nil {
			s.log.Warn("discovery create failed", "ip", h.IP, "error", err.Error())
		}
		return s.failHost(ctx, runID, h, &ident, "merge_failed")
	}
	nodeID, nodeName = n.ID, n.Name
	_ = nodeName
	if err := s.attachObserved(ctx, nodeID, h, true); err != nil {
		return s.failHost(ctx, runID, h, &ident, "merge_failed")
	}
	_ = s.stampNode(ctx, nodeID, runID)
	_ = s.clearCandidate(ctx, h.IP)
	if err := s.saveOutcome(ctx, runID, h, "created", "", nodeID, outcomeDetail(h, &ident, "")); err != nil {
		return "", "", err
	}
	return "created", "", nil
}

func decideMatch(serialHits, macHits, ipHits []nodeHit) (reason string, matched *nodeHit, moveFrom string) {
	if len(serialHits) > 1 || len(macHits) > 1 || len(ipHits) > 1 {
		return "Several devices match this host", firstHit(serialHits, macHits, ipHits), ""
	}
	var serial, byMAC, byIP *nodeHit
	if len(serialHits) == 1 {
		serial = &serialHits[0]
	}
	if len(macHits) == 1 {
		byMAC = &macHits[0]
	}
	if len(ipHits) == 1 {
		byIP = &ipHits[0]
	}
	if serial != nil && byMAC != nil && serial.ID != byMAC.ID {
		return "Serial and MAC match different devices", serial, ""
	}
	if serial != nil {
		matched = serial
	} else if byMAC != nil {
		matched = byMAC
	}
	if matched != nil && byIP != nil && byIP.ID != matched.ID {
		return "", matched, byIP.ID // the address moved; the old row is closed by the caller
	}
	if matched == nil && byIP != nil {
		matched = byIP
	}
	if matched != nil && matched.Archived {
		return "Matches archived node " + matched.Name, matched, ""
	}
	return "", matched, ""
}

func firstHit(groups ...[]nodeHit) *nodeHit {
	for _, g := range groups {
		if len(g) > 0 {
			h := g[0]
			return &h
		}
	}
	return nil
}

func (s *Service) matchHost(ctx context.Context, h foundHost, id *fingerprint.Identity) (serialHits, macHits, ipHits []nodeHit, err error) {
	serial := ""
	vendor := ""
	if id != nil {
		serial = strings.TrimSpace(id.Serial)
		vendor = strings.TrimSpace(id.Vendor)
	}
	if serial == "" {
		serial = strings.TrimSpace(h.Obs.Serial)
	}
	if serial != "" {
		serialHits, err = s.queryHits(ctx, `SELECT n.id::text, n.name, z.name, n.archived_at IS NOT NULL
			FROM nodes n JOIN zones z ON z.id=n.zone_id
			WHERE n.serial <> '' AND lower(n.serial)=lower($1)
			  AND ($2='' OR n.vendor='' OR lower(n.vendor)=lower($2))`, serial, vendor)
		if err != nil {
			return nil, nil, nil, err
		}
	}
	if h.MAC != "" {
		macHits, err = s.queryHits(ctx, `SELECT DISTINCT n.id::text, n.name, z.name, n.archived_at IS NOT NULL
			FROM interfaces i JOIN nodes n ON n.id=i.node_id JOIN zones z ON z.id=n.zone_id
			WHERE i.mac=$1::macaddr`, h.MAC)
		if err != nil {
			return nil, nil, nil, err
		}
	}
	ipHits, err = s.queryHits(ctx, `SELECT n.id::text, n.name, z.name, n.archived_at IS NOT NULL
		FROM node_ips ip JOIN nodes n ON n.id=ip.node_id JOIN zones z ON z.id=n.zone_id
		WHERE ip.ip=$1::inet AND ip.last_seen_at IS NULL`, h.IP)
	return serialHits, macHits, ipHits, err
}

func (s *Service) queryHits(ctx context.Context, sql string, args ...any) ([]nodeHit, error) {
	rows, err := s.pool.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []nodeHit
	seen := map[string]bool{}
	for rows.Next() {
		var h nodeHit
		if err := rows.Scan(&h.ID, &h.Name, &h.Zone, &h.Archived); err != nil {
			return nil, err
		}
		if seen[h.ID] {
			continue
		}
		seen[h.ID] = true
		out = append(out, h)
	}
	return out, rows.Err()
}

func (s *Service) nodeMACs(ctx context.Context, id string) ([]string, error) {
	rows, err := s.pool.Query(ctx, `SELECT coalesce(mac::text,'') FROM interfaces WHERE node_id=$1`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var m string
		if err := rows.Scan(&m); err != nil {
			return nil, err
		}
		out = append(out, normalMAC(m))
	}
	return out, rows.Err()
}

func (s *Service) nodeFlags(ctx context.Context, id string) (locked, archived bool, err error) {
	err = s.pool.QueryRow(ctx, `SELECT identity_locked, archived_at IS NOT NULL FROM nodes WHERE id=$1`, id).Scan(&locked, &archived)
	return
}

func (s *Service) isIgnored(ctx context.Context, ip, mac string) (bool, error) {
	var n int
	err := s.pool.QueryRow(ctx, `SELECT count(*) FROM discovery_ignores WHERE (kind='ip' AND value=$1) OR (kind='mac' AND $2<>'' AND value=$2)`, ip, mac).Scan(&n)
	return n > 0, err
}

func (s *Service) closeIP(ctx context.Context, nodeID, ip string) error {
	_, err := s.pool.Exec(ctx, `UPDATE node_ips SET last_seen_at=$3, is_primary=false WHERE node_id=$1 AND ip=$2::inet AND last_seen_at IS NULL`, nodeID, ip, s.now().UTC())
	return err
}

func (s *Service) uniqueName(ctx context.Context, zone, base string) (string, error) {
	base = strings.TrimSpace(base)
	if base == "" {
		base = "host"
	}
	base = trimRunes(base, 100)
	for i := 1; i < 300; i++ {
		name := base
		if i > 1 {
			suf := "-" + itoa(i)
			name = trimRunes(base, 100-len(suf)) + suf
		}
		var exists bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM nodes n JOIN zones z ON z.id=n.zone_id
			WHERE z.name=$1 AND lower(n.name)=lower($2) AND n.archived_at IS NULL)`, zone, name).Scan(&exists); err != nil {
			return "", err
		}
		if !exists {
			return name, nil
		}
	}
	return "", apierr.Conflict("node_name_taken", "That name is taken", "No free name was left in this zone.")
}

// writeNode creates or updates a node. applyIdentity writes vendor, series, model and platform.
// create picks a free name. An empty id creates; a set id updates and does not rename.
// fieldOverride carries the edits a person confirmed on the review form.
type fieldOverride struct {
	Name, Type, Zone *string
}

func (s *Service) writeNode(ctx context.Context, p *identity.Principal, src inventory.Source, id, zone, name, typ string, ident *fingerprint.Identity, h foundHost, applyIdentity, create bool, over *fieldOverride) (*inventory.Node, error) {
	in := inventory.NodeInput{}
	if create {
		free, err := s.uniqueName(ctx, zone, name)
		if err != nil {
			return nil, err
		}
		in.Name = ptr(free)
		if typ == "" {
			typ = "other"
		}
		in.Type = ptr(typ)
		in.Zone = ptr(zone)
	}
	if applyIdentity && ident != nil {
		if ident.Vendor != "" {
			in.Vendor = ptr(ident.Vendor)
		}
		if ident.Series != "" {
			in.Series = ptr(ident.Series)
		}
		if ident.Model != "" {
			in.Model = ptr(ident.Model)
		}
		if ident.Platform != "" {
			in.Platform = ptr(ident.Platform)
		}
	}
	fw := ""
	if ident != nil {
		fw = ident.Firmware
	}
	if fw == "" {
		fw = h.Obs.Firmware
	}
	if fw != "" {
		in.Firmware = ptr(fw)
	}
	if ident != nil && ident.Serial != "" && applyIdentity {
		in.Serial = ptr(ident.Serial)
	}
	if !create && over != nil {
		if over.Name != nil && strings.TrimSpace(*over.Name) != "" {
			in.Name = ptr(trimRunes(strings.TrimSpace(*over.Name), 100))
		}
		if over.Type != nil && strings.TrimSpace(*over.Type) != "" {
			in.Type = ptr(strings.TrimSpace(*over.Type))
		}
		if over.Zone != nil && strings.TrimSpace(*over.Zone) != "" {
			in.Zone = ptr(strings.TrimSpace(*over.Zone))
		}
	}
	if create {
		for try := 0; try < 4; try++ {
			n, err := s.inv.Create(ctx, p, in, src)
			if problemCode(err) == "node_name_taken" && in.Name != nil {
				free, nerr := s.uniqueName(ctx, zone, *in.Name+"-2")
				if nerr != nil {
					return nil, err
				}
				in.Name = ptr(free)
				continue
			}
			return n, err
		}
		return nil, apierr.Conflict("node_name_taken", "That name is taken", "No free name was left in this zone.")
	}
	var version int
	if src == inventory.SourceManual {
		if err := s.pool.QueryRow(ctx, `SELECT version FROM nodes WHERE id=$1`, id).Scan(&version); err != nil {
			return nil, err
		}
	}
	return s.inv.Update(ctx, p, id, in, version, src)
}

var portNames = map[int]string{
	22: "ssh", 23: "telnet", 53: "dns", 80: "http", 443: "https", 445: "smb",
	135: "msrpc", 139: "netbios", 3389: "rdp",
	3306: "mysql", 5432: "postgres", 8006: "proxmox", 8080: "http-alt", 8443: "https-alt",
	902: "vmware", 5000: "synology", 5001: "synology",
}

func (s *Service) attachObserved(ctx context.Context, nodeID string, h foundHost, claimIP bool) error {
	if _, err := uuid.Parse(nodeID); err != nil {
		return err
	}
	now := s.now().UTC()
	if claimIP && h.IP != "" {
		if _, err := s.pool.Exec(ctx, `UPDATE node_ips SET last_seen_at=$2, is_primary=false WHERE ip=$1::inet AND node_id<>$3 AND last_seen_at IS NULL`, h.IP, now, nodeID); err != nil {
			return err
		}
		if _, err := s.pool.Exec(ctx, `INSERT INTO node_ips (node_id, ip, is_primary)
			VALUES ($1,$2::inet, NOT EXISTS (SELECT 1 FROM node_ips i WHERE i.node_id=$1 AND i.is_primary AND i.last_seen_at IS NULL))
			ON CONFLICT (node_id, ip) DO UPDATE SET last_seen_at=NULL`, nodeID, h.IP); err != nil {
			return err
		}
	}
	if h.MAC != "" {
		var exists bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM interfaces WHERE node_id=$1 AND mac=$2::macaddr)`, nodeID, h.MAC).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			rows, err := s.pool.Query(ctx, `SELECT lower(name) FROM interfaces WHERE node_id=$1`, nodeID)
			if err != nil {
				return err
			}
			used := map[string]bool{}
			for rows.Next() {
				var name string
				if err := rows.Scan(&name); err != nil {
					rows.Close()
					return err
				}
				used[name] = true
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				return err
			}
			ifname := "eth0"
			for i := 0; i < 64 && used[ifname]; i++ {
				ifname = "eth" + itoa(i+1)
			}
			iid, err := uuid.NewV7()
			if err != nil {
				return err
			}
			if _, err := s.pool.Exec(ctx, `INSERT INTO interfaces (id, node_id, name, mac, speed, oper_up) VALUES ($1,$2,$3,$4::macaddr,'',true)`, iid, nodeID, ifname, h.MAC); err != nil {
				return err
			}
		}
	}
	for _, port := range h.OpenPorts {
		name := portNames[port]
		if _, err := s.pool.Exec(ctx, `INSERT INTO node_services (node_id, port, proto, name, state) VALUES ($1,$2,'tcp',$3,'candidate')
			ON CONFLICT (node_id, port, proto) DO UPDATE SET name=EXCLUDED.name, state='candidate'`, nodeID, port, name); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) stampNode(ctx context.Context, nodeID, runID string) error {
	var raw []byte
	if err := s.pool.QueryRow(ctx, `SELECT provenance FROM nodes WHERE id=$1`, nodeID).Scan(&raw); err != nil {
		return err
	}
	prov := map[string]any{}
	_ = json.Unmarshal(raw, &prov)
	src := "discovery"
	if runID != "" {
		src = "discovery:" + runID
	}
	for k, v := range prov {
		obj, ok := v.(map[string]any)
		if !ok {
			continue
		}
		obj["source"] = src
		prov[k] = obj
	}
	b, err := json.Marshal(prov)
	if err != nil {
		return err
	}
	_, err = s.pool.Exec(ctx, `UPDATE nodes SET last_seen_at=$2, provenance=$3 WHERE id=$1`, nodeID, s.now().UTC(), b)
	return err
}

func outcomeDetail(h foundHost, id *fingerprint.Identity, tab string) map[string]any {
	d := map[string]any{"methods": h.Methods}
	if h.RTT > 0 {
		d["rtt_ms"] = int(h.RTT / time.Millisecond)
	}
	if id != nil {
		d["confidence"] = id.Confidence
		if id.Model != "" {
			d["model"] = id.Model
		}
	}
	if tab != "" {
		d["tab"] = tab
	}
	if h.ICMPFailed && h.Unprivileged {
		d["icmp_error"] = "icmp_unprivileged"
	}
	if h.Methods == nil {
		d["methods"] = []string{}
	}
	return d
}

func (s *Service) saveOutcome(ctx context.Context, runID string, h foundHost, outcome, code, nodeID string, detail map[string]any) error {
	if _, err := uuid.Parse(runID); err != nil {
		return nil
	}
	raw, err := json.Marshal(detail)
	if err != nil {
		return err
	}
	var node any
	if nodeID != "" {
		node = nodeID
	}
	id, err := uuid.NewV7()
	if err != nil {
		return err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `INSERT INTO discovery_host_outcomes (id, run_id, ip, mac, outcome, error_code, node_id, detail)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
		ON CONFLICT (run_id, ip) DO UPDATE SET mac=EXCLUDED.mac, outcome=EXCLUDED.outcome, error_code=EXCLUDED.error_code, node_id=EXCLUDED.node_id, detail=EXCLUDED.detail`,
		id, runID, h.IP, h.MAC, outcome, code, node, raw); err != nil {
		return err
	}
	if nodeID != "" {
		if err := s.record(ctx, tx, nil, "discovery.host.merged", "node", nodeID, h.IP, map[string]any{"run_id": runID, "outcome": outcome, "ip": h.IP}); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (s *Service) failHost(ctx context.Context, runID string, h foundHost, id *fingerprint.Identity, code string) (string, string, error) {
	if err := s.saveOutcome(ctx, runID, h, "failed", code, "", outcomeDetail(h, id, "")); err != nil {
		return "", "", err
	}
	return "failed", "", nil
}

func (s *Service) candidateFrom(t *Target, h foundHost, id *fingerprint.Identity, tab, reason, nodeID string) *Candidate {
	c := &Candidate{
		IP: h.IP, MAC: h.MAC, NameGuess: nameGuess(h, id), Zone: t.Zone, Tab: tab,
		ConflictReason: reason, MatchNodeID: nodeID, Observation: h.Obs, Evidence: []fingerprint.Evidence{},
	}
	if t != nil {
		c.RunID = ""
	}
	if id != nil {
		c.Vendor, c.Series, c.Model, c.Platform = id.Vendor, id.Series, id.Model, id.Platform
		c.VendorName, c.SeriesName, c.ModelName, c.PlatformName = id.VendorName, id.SeriesName, id.ModelName, id.PlatformName
		c.Category, c.Confidence, c.Firmware, c.Serial = id.Category, id.Confidence, id.Firmware, id.Serial
		if id.Evidence != nil {
			c.Evidence = id.Evidence
		}
		c.Identity = id
	}
	if c.NameGuess == "" {
		c.NameGuess = h.IP
	}
	return c
}

func (s *Service) saveCandidate(ctx context.Context, p *identity.Principal, c *Candidate, fromUser bool) error {
	if c.Zone == "" {
		c.Zone = "Unassigned"
	}
	zid, canon, err := s.zoneByName(ctx, c.Zone)
	if err != nil {
		return err
	}
	c.Zone = canon
	ev, err := json.Marshal(c.Evidence)
	if err != nil {
		return err
	}
	obs, err := json.Marshal(c.Observation)
	if err != nil {
		return err
	}
	var match, run any
	if c.MatchNodeID != "" && c.MatchNodeID != "mac-unknown" {
		if _, err := uuid.Parse(c.MatchNodeID); err == nil {
			match = c.MatchNodeID
		}
	}
	if c.RunID != "" {
		if _, err := uuid.Parse(c.RunID); err == nil {
			run = c.RunID
		}
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var existing string
	err = tx.QueryRow(ctx, `SELECT id::text FROM discovery_candidates WHERE ip=$1`, c.IP).Scan(&existing)
	created := isNoRows(err)
	if err != nil && !created {
		return err
	}
	now := s.now().UTC()
	if created {
		id, err := uuid.NewV7()
		if err != nil {
			return err
		}
		c.ID = id.String()
		c.FirstSeen, c.LastSeen = now, now
		if _, err := tx.Exec(ctx, `INSERT INTO discovery_candidates (id, ip, mac, name_guess, zone_id, tab, vendor_slug, series_slug, model_slug, platform_slug,
			vendor_name, series_name, model_name, platform_name, category, confidence, firmware, serial, evidence, observation, conflict_reason, match_node_id, run_id, first_seen_at, last_seen_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$24)`,
			id, c.IP, c.MAC, c.NameGuess, zid, c.Tab, c.Vendor, c.Series, c.Model, c.Platform,
			c.VendorName, c.SeriesName, c.ModelName, c.PlatformName, c.Category, c.Confidence, c.Firmware, c.Serial, ev, obs, c.ConflictReason, match, run, now); err != nil {
			return err
		}
	} else {
		c.ID = existing
		c.LastSeen = now
		if _, err := tx.Exec(ctx, `UPDATE discovery_candidates SET mac=$2, name_guess=$3, zone_id=$4, tab=$5, vendor_slug=$6, series_slug=$7, model_slug=$8, platform_slug=$9,
			vendor_name=$10, series_name=$11, model_name=$12, platform_name=$13, category=$14, confidence=$15, firmware=$16, serial=$17, evidence=$18, observation=$19,
			conflict_reason=$20, match_node_id=$21, run_id=$22, last_seen_at=$23 WHERE ip=$1`,
			c.IP, c.MAC, c.NameGuess, zid, c.Tab, c.Vendor, c.Series, c.Model, c.Platform,
			c.VendorName, c.SeriesName, c.ModelName, c.PlatformName, c.Category, c.Confidence, c.Firmware, c.Serial, ev, obs, c.ConflictReason, match, run, now); err != nil {
			return err
		}
	}
	action := "discovery.candidate.updated"
	if created {
		action = "discovery.candidate.created"
	}
	actor := p
	if !fromUser {
		actor = nil
	}
	if err := s.record(ctx, tx, actor, action, "discovery_candidate", c.ID, c.IP, map[string]any{"tab": c.Tab, "ip": c.IP}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	evName := "discovery.candidate.updated"
	if created {
		evName = "discovery.candidate.created"
	}
	s.publish(evName, map[string]any{"id": c.ID, "ip": c.IP, "tab": c.Tab, "action": strings.TrimPrefix(action, "discovery.candidate.")})
	return nil
}

func (s *Service) clearCandidate(ctx context.Context, ip string) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM discovery_candidates WHERE ip=$1`, ip)
	if err != nil {
		return err
	}
	if tag.RowsAffected() > 0 {
		s.publish("discovery.candidate.updated", map[string]any{"ip": ip, "action": "cleared"})
	}
	return nil
}

// systemPrincipal is who scheduled scans act as; it may write devices everywhere and shows as "Discovery" in the audit log.
func systemPrincipal() *identity.Principal {
	perms := map[string]bool{"node.read": true, "node.write": true, "link.write": true}
	return &identity.Principal{UserID: "00000000-0000-0000-0000-000000000000", Name: "Discovery", Grants: []identity.Grant{{Role: "Owner", ScopeType: "all", Permissions: perms}}}
}
