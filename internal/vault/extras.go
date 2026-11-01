package vault

import (
	"context"
	"encoding/json"
	"net"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	"github.com/jooservices/network-management/internal/platform/crypto"
	"github.com/jooservices/network-management/internal/platform/secret"
	"github.com/jooservices/network-management/internal/status"
)

// RevealReasons returns the reasons the caller gave most recently, newest first, so the reveal dialog can offer them as one-click chips.
func (s *Service) RevealReasons(ctx context.Context, p *identity.Principal) ([]string, error) {
	rows, err := s.pool.Query(ctx, `SELECT reason FROM (SELECT detail->>'reason' AS reason, max(id) AS last FROM audit_events
		WHERE action='credential.revealed' AND actor_id=$1 AND coalesce(detail->>'reason','') <> '' GROUP BY 1) r ORDER BY last DESC LIMIT 5`, p.UserID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var r string
		if err := rows.Scan(&r); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// ProfilePatch changes a profile. Absent fields stay as they are; a secret, when given, replaces the stored one.
type ProfilePatch struct {
	Name      *string         `json:"name"`
	Username  *string         `json:"username"`
	ZoneScope *string         `json:"zone_scope"`
	Params    *map[string]any `json:"params"`
	Secret    secret.Secret   `json:"secret"`
}

// UpdateProfile edits a profile. The audit entry names the fields that changed, never a secret.
func (s *Service) UpdateProfile(ctx context.Context, p *identity.Principal, id string, in ProfilePatch) (*Profile, error) {
	if !p.Can("credential.write") {
		return nil, apierr.Forbidden
	}
	pid, err := uuid.Parse(id)
	if err != nil {
		return nil, apierr.NotFound
	}
	v := &apierr.Validation{}
	if in.Name != nil {
		n := strings.TrimSpace(*in.Name)
		in.Name = &n
		if l := len([]rune(n)); l == 0 || l > 60 {
			v.Add("name", "field_invalid", "The name must be 1 to 60 characters.")
		}
	}
	if !v.Empty() {
		return nil, v
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var cur Profile
	var raw []byte
	if err := tx.QueryRow(ctx, `SELECT name, kind, zone_scope, priority, username, params FROM credential_profiles WHERE id=$1 FOR UPDATE`, pid).Scan(&cur.Name, &cur.Kind, &cur.ZoneScope, &cur.Priority, &cur.Username, &raw); err != nil {
		return nil, apierr.NotFound
	}
	_ = json.Unmarshal(raw, &cur.Params)
	cur.ID = id
	changed := []string{}
	if in.Name != nil && *in.Name != cur.Name {
		cur.Name = *in.Name
		changed = append(changed, "name")
	}
	if in.Username != nil && *in.Username != cur.Username {
		cur.Username = *in.Username
		changed = append(changed, "username")
	}
	if in.ZoneScope != nil && *in.ZoneScope != cur.ZoneScope {
		cur.ZoneScope = *in.ZoneScope
		changed = append(changed, "zone_scope")
	}
	if in.Params != nil {
		cur.Params = nilMap(*in.Params)
		changed = append(changed, "params")
	}
	params, _ := json.Marshal(nilMap(cur.Params))
	if _, err := tx.Exec(ctx, `UPDATE credential_profiles SET name=$2, zone_scope=$3, username=$4, params=$5 WHERE id=$1`, pid, cur.Name, cur.ZoneScope, cur.Username, params); err != nil {
		if strings.Contains(err.Error(), "credential_profiles_name_key") {
			return nil, apierr.Conflict("profile_name_taken", "That name is used", "Choose another profile name.")
		}
		return nil, err
	}
	if in.Secret.IsSet() {
		e, err := crypto.Seal(s.kek, []byte(in.Secret.Reveal()), profileAAD(pid))
		if err != nil {
			return nil, err
		}
		env, _ := e.Marshal()
		if _, err := tx.Exec(ctx, `UPDATE credential_profiles SET secret=$2, rotated_at=now() WHERE id=$1`, pid, env); err != nil {
			return nil, err
		}
		changed = append(changed, "secret")
	}
	if err := tx.QueryRow(ctx, `SELECT rotated_at FROM credential_profiles WHERE id=$1`, pid).Scan(&cur.RotatedAt); err != nil {
		return nil, err
	}
	if err := s.audit.Record(ctx, tx, audit.Event{Actor: p.Actor(), Action: "profile.updated", TargetType: "profile", TargetID: id, TargetName: cur.Name, Detail: map[string]any{"changed": changed}}); err != nil {
		return nil, err
	}
	return &cur, tx.Commit(ctx)
}

// ProfileTest is the outcome of trying a profile against one address.
type ProfileTest struct {
	Result     string `json:"result"` // passed or failed
	Reason     string `json:"reason,omitempty"`
	Banner     string `json:"banner,omitempty"`
	DurationMS int64  `json:"duration_ms"`
}

// TestProfile checks that the address answers on the profile's protocol (SSH on port 22, SNMP by ping). Version 1 has no SNMP or SSH
// client, so the credential itself is not tried; the answer says so. Hypervisor profiles are tested from the connection screen.
func (s *Service) TestProfile(ctx context.Context, p *identity.Principal, id, address string) (*ProfileTest, error) {
	if !p.Can("credential.write") {
		return nil, apierr.Forbidden
	}
	pid, err := uuid.Parse(id)
	if err != nil {
		return nil, apierr.NotFound
	}
	var kind, name string
	if err := s.pool.QueryRow(ctx, `SELECT kind, name FROM credential_profiles WHERE id=$1`, pid).Scan(&kind, &name); err != nil {
		return nil, apierr.NotFound
	}
	if kind == "hypervisor-api" {
		return nil, apierr.Field("address", "not_supported", "Test hypervisor credentials from the connection screen.")
	}
	ip := net.ParseIP(strings.TrimSpace(address))
	if ip == nil {
		return nil, apierr.Field("address", "field_invalid", "Enter an IP address such as 10.0.0.5.")
	}
	if s.Prober == nil {
		return nil, apierr.New(503, "tester_unavailable", "The test is not available", "No network checker is running.")
	}
	probe := status.Probe{Kind: "icmp", Addr: ip.String()}
	if kind == "ssh" {
		probe = status.Probe{Kind: "tcp", Addr: ip.String(), Port: 22}
	}
	res := s.Prober.Probe(ctx, probe)
	out := &ProfileTest{Result: "passed", DurationMS: res.Latency.Milliseconds()}
	if res.Latency > 0 && out.DurationMS == 0 {
		out.DurationMS = 1
	}
	if res.OK {
		if kind == "ssh" {
			out.Banner = "The SSH port answered. The key or password itself is tried when a scan uses this profile."
		} else {
			out.Banner = "The device answered. The SNMP credentials are tried when a scan uses this profile."
		}
	} else {
		out.Result = "failed"
		out.Reason = "unreachable"
		if strings.Contains(res.Reason, "timeout") {
			out.Reason = "timeout"
		}
	}
	_ = s.audit.Record(ctx, s.pool, audit.Event{Actor: p.Actor(), Action: "profile.tested", TargetType: "profile", TargetID: id, TargetName: name, Detail: map[string]any{"address": ip.String(), "result": out.Result}})
	return out, nil
}

var _ = time.Second
