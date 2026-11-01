package vault_test

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apptest"
	"github.com/jooservices/network-management/internal/platform/crypto"
	"github.com/jooservices/network-management/internal/status"
	"github.com/jooservices/network-management/internal/vault"
)

type m = map[string]any

const canary = "CANARY-Sup3r-s3cret-91"

func newVault(t *testing.T) (*apptest.App, *vault.Service) {
	t.Helper()
	var svc *vault.Service
	app := apptest.New(t, func(api chi.Router, a *apptest.App) {
		inventory.New(a.Pool, nil).Routes(api)
		svc = vault.New(a.Pool, a.KEK, a.Identity, a.Clock)
		svc.Routes(api)
	})
	return app, svc
}

func node(t *testing.T, c *apptest.Client, name, zone string) string {
	t.Helper()
	body := m{"name": name, "type": "switch"}
	if zone != "" {
		c.Write("POST", "/zones", m{"name": zone})
		body["zone"] = zone
	}
	r := c.Write("POST", "/nodes", body)
	if r.Status != 201 {
		t.Fatalf("node: %d %s", r.Status, r.Raw)
	}
	return r.Body["id"].(string)
}

func cred(t *testing.T, c *apptest.Client, nodeID string, body m) apptest.Resp {
	t.Helper()
	return c.Write("POST", "/nodes/"+nodeID+"/credentials", body)
}

func TestCreateListAndValidation(t *testing.T) {
	app, _ := newVault(t)
	o := app.Owner
	n := node(t, o, "sim-vigor3912s", "")
	if r := cred(t, o, n, m{}); r.Status != 422 || !strings.Contains(r.Raw, "label") || !strings.Contains(r.Raw, "kind") || !strings.Contains(r.Raw, "secret") {
		t.Fatalf("required fields: %d %s", r.Status, r.Raw)
	}
	if r := cred(t, o, n, m{"label": "x", "kind": "telnet", "secret": "pw"}); r.Status != 422 {
		t.Fatalf("kind: %d", r.Status)
	}
	if r := cred(t, o, "00000000-0000-0000-0000-000000000000", m{"label": "x", "kind": "ssh", "secret": "pw"}); r.Status != 404 {
		t.Fatalf("unknown node: %d", r.Status)
	}
	r := cred(t, o, n, m{"label": " Admin SSH ", "kind": "ssh", "username": "admin", "secret": canary})
	if r.Status != 201 || r.Body["label"] != "Admin SSH" || r.Body["version"].(float64) != 1 || r.Body["rotation_overdue"] != false {
		t.Fatalf("create: %d %s", r.Status, r.Raw)
	}
	if strings.Contains(r.Raw, canary) || r.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("the secret must never come back: %s", r.Raw)
	}
	if r := cred(t, o, n, m{"label": "admin ssh", "kind": "ssh", "secret": "x"}); r.Status != 409 || r.Code() != "credential_label_taken" {
		t.Fatalf("label unique per device: %d %s", r.Status, r.Raw)
	}
	l := o.Get("/nodes/" + n + "/credentials")
	if l.Status != 200 || len(l.Body["items"].([]any)) != 1 || strings.Contains(l.Raw, canary) {
		t.Fatalf("list: %s", l.Raw)
	}
	viewer := app.User("Viewer", "all")
	if v := viewer.Get("/nodes/" + n + "/credentials"); v.Status != 200 || len(v.Body["items"].([]any)) != 1 {
		t.Fatalf("a Viewer sees that credentials exist: %d", v.Status)
	}
	if v := cred(t, viewer, n, m{"label": "y", "kind": "ssh", "secret": "pw"}); v.Status != 403 {
		t.Fatalf("a Viewer cannot store credentials: %d", v.Status)
	}
	id := r.Body["id"].(string)
	if u := o.Write("PATCH", "/credentials/"+id, m{"label": "Root SSH", "username": "root"}); u.Status != 200 || u.Body["label"] != "Root SSH" || u.Body["username"] != "root" || u.Body["version"].(float64) != 1 {
		t.Fatalf("metadata update keeps the version: %d %s", u.Status, u.Raw)
	}
}

func TestRevealNeedsPermissionReasonAndFreshCode(t *testing.T) {
	app, _ := newVault(t)
	o := app.Owner
	n := node(t, o, "sim-ds925", "")
	id := cred(t, o, n, m{"label": "DSM admin", "kind": "web", "secret": canary}).Body["id"].(string)
	url := "/credentials/" + id + "/reveal"
	if r := o.Write("POST", url, m{"reason": "ok", "totp_code": app.OwnerCode()}); r.Status != 422 || r.Code() != "reason_required" {
		t.Fatalf("short reason: %d %s", r.Status, r.Raw)
	}
	if r := o.Write("POST", url, m{"reason": "firmware check", "totp_code": "000000"}); r.Status != 422 || r.Code() != "totp_invalid" {
		t.Fatalf("wrong code: %d %s", r.Status, r.Raw)
	}
	code := app.OwnerCode()
	r := o.Write("POST", url, m{"reason": "firmware check", "totp_code": code})
	if r.Status != 200 || r.Body["secret"] != canary || r.Header.Get("Cache-Control") != "no-store" || r.Body["hide_after_seconds"].(float64) != 15 {
		t.Fatalf("reveal: %d %s", r.Status, r.Raw)
	}
	if r2 := o.Write("POST", url, m{"reason": "firmware check", "totp_code": code}); r2.Status != 422 {
		t.Fatalf("the same code must not work twice: %d %s", r2.Status, r2.Raw)
	}
	if v := app.User("Viewer", "all").Write("POST", url, m{"reason": "curious me", "totp_code": "123456"}); v.Status != 403 {
		t.Fatalf("a Viewer cannot reveal: %d", v.Status)
	}
	// audit shows who, why and when, and never the secret
	entries, _, _ := audit.List(context.Background(), app.Pool, audit.Filter{ActionLike: "credential."})
	var revealed, denied bool
	for _, e := range entries {
		b, _ := json.Marshal(e)
		if strings.Contains(string(b), canary) {
			t.Fatalf("the audit log leaked the secret: %s", b)
		}
		revealed = revealed || (e.Action == "credential.revealed" && e.Detail["reason"] == "firmware check" && e.ActorName == "Viet Vu")
		denied = denied || e.Action == "credential.reveal.denied"
	}
	if !revealed || !denied {
		t.Fatalf("expected reveal and denied entries: %+v", entries)
	}
	l := o.Get("/nodes/" + n + "/credentials")
	if l.Body["items"].([]any)[0].(m)["last_revealed_by"] != "Viet Vu" {
		t.Fatalf("last reveal is recorded: %s", l.Raw)
	}
}

func TestRevealRateLimit(t *testing.T) {
	app, svc := newVault(t)
	o := app.Owner
	n := node(t, o, "sw", "")
	id := cred(t, o, n, m{"label": "a", "kind": "ssh", "secret": canary}).Body["id"].(string)
	svc.RevealPerMinute = 1
	first := o.Write("POST", "/credentials/"+id+"/reveal", m{"reason": "rate test", "totp_code": app.OwnerCode()})
	second := o.Write("POST", "/credentials/"+id+"/reveal", m{"reason": "rate test", "totp_code": app.OwnerCode()}) // 31 s later
	if first.Status != 200 || second.Status != 429 || second.Code() != "reveal_rate_limited" {
		t.Fatalf("one reveal then a 429: %d %d %s", first.Status, second.Status, second.Raw)
	}
}

func TestRotateRestoreAndOverdue(t *testing.T) {
	app, _ := newVault(t)
	o := app.Owner
	n := node(t, o, "sim-esxi-01", "")
	id := cred(t, o, n, m{"label": "ESXi root", "kind": "api", "username": "root", "secret": "first-secret-1"}).Body["id"].(string)
	if r := o.Write("POST", "/credentials/"+id+"/rotate", m{"secret": ""}); r.Status != 422 {
		t.Fatalf("empty new secret: %d", r.Status)
	}
	r := o.Write("POST", "/credentials/"+id+"/rotate", m{"secret": "second-secret-2"})
	if r.Status != 200 || r.Body["version"].(float64) != 2 {
		t.Fatalf("rotate: %d %s", r.Status, r.Raw)
	}
	vs := o.Get("/credentials/" + id + "/versions")
	items := vs.Body["items"].([]any)
	if len(items) != 2 || items[0].(m)["current"] != true || strings.Contains(vs.Raw, "secret") {
		t.Fatalf("history lists versions, no secrets: %s", vs.Raw)
	}
	reveal := func() string {
		x := o.Write("POST", "/credentials/"+id+"/reveal", m{"reason": "checking value", "totp_code": app.OwnerCode()})
		if x.Status != 200 {
			t.Fatalf("reveal: %d %s", x.Status, x.Raw)
		}
		return x.Body["secret"].(string)
	}
	if got := reveal(); got != "second-secret-2" {
		t.Fatalf("after rotate: %q", got)
	}
	if r := app.User("Operator", "all").Write("POST", "/credentials/"+id+"/restore", m{"version": 1}); r.Status != 403 {
		t.Fatalf("only an Owner restores a version: %d %s", r.Status, r.Raw)
	}
	rs := o.Write("POST", "/credentials/"+id+"/restore", m{"version": 1})
	if rs.Status != 200 || rs.Body["version"].(float64) != 3 {
		t.Fatalf("restore creates a new version: %d %s", rs.Status, rs.Raw)
	}
	if got := reveal(); got != "first-secret-1" {
		t.Fatalf("after restore: %q", got)
	}
	if r := o.Write("POST", "/credentials/"+id+"/restore", m{"version": 99}); r.Status != 404 {
		t.Fatalf("unknown version: %d", r.Status)
	}
	if _, err := app.Pool.Exec(context.Background(), "UPDATE credentials SET rotated_at = now() - interval '130 days' WHERE id=$1", id); err != nil {
		t.Fatal(err)
	}
	l := o.Get("/nodes/" + n + "/credentials").Body["items"].([]any)[0].(m)
	if l["rotation_overdue"] != true || l["age_days"].(float64) < 129 {
		t.Fatalf("overdue: %v", l)
	}
	if d := o.Write("DELETE", "/credentials/"+id, nil); d.Status != 204 {
		t.Fatalf("delete: %d", d.Status)
	}
	var left int
	_ = app.Pool.QueryRow(context.Background(), "SELECT (SELECT count(*) FROM credentials) + (SELECT count(*) FROM credential_versions)").Scan(&left)
	if left != 0 {
		t.Fatalf("deleting destroys the history too: %d rows left", left)
	}
}

func TestVaultLockUnlock(t *testing.T) {
	app, _ := newVault(t)
	o := app.Owner
	n := node(t, o, "sw", "")
	cred(t, o, n, m{"label": "a", "kind": "ssh", "secret": canary})
	if r := o.Get("/vault/credentials"); r.Status != 423 || r.Code() != "vault_locked" {
		t.Fatalf("locked by default: %d %s", r.Status, r.Raw)
	}
	if st := o.Get("/vault/status"); st.Body["unlocked"] != false || st.Body["credentials"].(float64) != 1 || len(st.Body["kek_id"].(string)) != 8 {
		t.Fatalf("status: %s", st.Raw)
	}
	if r := o.Write("POST", "/vault/unlock", m{"totp_code": "111111"}); r.Status != 422 {
		t.Fatalf("wrong code: %d", r.Status)
	}
	if r := o.Write("POST", "/vault/unlock", m{"totp_code": app.OwnerCode()}); r.Status != 200 || r.Body["unlocked"] != true {
		t.Fatalf("unlock: %d %s", r.Status, r.Raw)
	}
	if r := o.Get("/vault/credentials"); r.Status != 200 || len(r.Body["items"].([]any)) != 1 || strings.Contains(r.Raw, canary) {
		t.Fatalf("unlocked list: %d %s", r.Status, r.Raw)
	}
	app.Now = app.Now.Add(16 * 60 * time.Second)
	if r := o.Get("/vault/credentials"); r.Status != 423 {
		t.Fatalf("the vault closes itself after 15 minutes: %d", r.Status)
	}
	o.Write("POST", "/vault/unlock", m{"totp_code": app.OwnerCode()})
	if r := o.Write("POST", "/vault/lock", nil); r.Status != 204 {
		t.Fatalf("lock: %d", r.Status)
	}
	if r := o.Get("/vault/credentials"); r.Status != 423 {
		t.Fatalf("locked again: %d", r.Status)
	}
}

func TestNoEndpointOrLogEverLeaksTheSecret(t *testing.T) {
	app, svc := newVault(t)
	o := app.Owner
	n := node(t, o, "sw", "")
	id := cred(t, o, n, m{"label": "a", "kind": "ssh", "secret": canary}).Body["id"].(string)
	o.Write("POST", "/credentials/"+id+"/rotate", m{"secret": canary + "-2"})
	o.Write("POST", "/vault/unlock", m{"totp_code": app.OwnerCode()})
	for _, path := range []string{"/nodes/" + n, "/nodes/" + n + "/credentials", "/credentials/" + id + "/versions", "/vault/credentials", "/vault/status", "/nodes?q=CANARY", "/nodes/export", "/summary"} {
		if r := o.Get(path); strings.Contains(r.Raw, canary) {
			t.Fatalf("%s leaked the secret", path)
		}
	}
	var blob []byte
	rows, _ := app.Pool.Query(context.Background(), "SELECT secret FROM credentials UNION ALL SELECT secret FROM credential_versions")
	for rows.Next() {
		var b []byte
		_ = rows.Scan(&b)
		blob = append(blob, b...)
	}
	rows.Close()
	if bytes.Contains(blob, []byte(canary)) || len(blob) == 0 {
		t.Fatal("secrets must be stored only as sealed envelopes")
	}
	// the Go broker works for collectors and is audited, but returns a Secret that prints as redacted
	uid := uuid.MustParse(id)
	sec, err := svc.Use(context.Background(), uid, "scan 10.99.1.0/24")
	if err != nil || sec.Reveal() != canary+"-2" || strings.Contains(sec.String(), "CANARY") {
		t.Fatalf("broker: %v", err)
	}
	entries, _, _ := audit.List(context.Background(), app.Pool, audit.Filter{ActionLike: "credential.used"})
	if len(entries) != 1 || entries[0].ActorType != "system" || entries[0].Detail["purpose"] != "scan 10.99.1.0/24" {
		t.Fatalf("broker use is audited: %+v", entries)
	}
}

func TestZoneScopedPeopleOnlyReachTheirZone(t *testing.T) {
	app, _ := newVault(t)
	o := app.Owner
	a := node(t, o, "srv-a", "Servers")
	b := node(t, o, "rem-b", "Remote")
	ida := cred(t, o, a, m{"label": "a", "kind": "ssh", "secret": "pw-a-12345"}).Body["id"].(string)
	idb := cred(t, o, b, m{"label": "b", "kind": "ssh", "secret": "pw-b-12345"}).Body["id"].(string)
	sc := app.User("Operator", "zone:Servers")
	if r := sc.Get("/nodes/" + b + "/credentials"); r.Status != 404 {
		t.Fatalf("another zone's credentials are invisible: %d", r.Status)
	}
	if r := cred(t, sc, b, m{"label": "x", "kind": "ssh", "secret": "pw-x-12345"}); r.Status != 404 && r.Status != 403 {
		t.Fatalf("cannot add in another zone: %d", r.Status)
	}
	if r := cred(t, sc, a, m{"label": "own", "kind": "ssh", "secret": "pw-own-1234"}); r.Status != 201 {
		t.Fatalf("add in own zone: %d %s", r.Status, r.Raw)
	}
	if r := sc.Write("DELETE", "/credentials/"+idb, nil); r.Status != 404 && r.Status != 403 {
		t.Fatalf("delete in another zone: %d", r.Status)
	}
	if r := sc.Write("POST", "/credentials/"+ida+"/reveal", m{"reason": "own zone ok", "totp_code": "000000"}); r.Status != 422 {
		t.Fatalf("own zone passes permission, then the code is checked: %d %s", r.Status, r.Raw)
	}
	if r := sc.Write("POST", "/credentials/"+idb+"/reveal", m{"reason": "other zone", "totp_code": "000000"}); r.Status != 403 && r.Status != 404 {
		t.Fatalf("reveal in another zone: %d", r.Status)
	}
}

func TestProfilesOrderAndSecrecy(t *testing.T) {
	app, svc := newVault(t)
	o := app.Owner
	if r := o.Write("POST", "/vault/profiles", m{"name": "", "kind": "x"}); r.Status != 422 {
		t.Fatalf("validation: %d", r.Status)
	}
	p1 := o.Write("POST", "/vault/profiles", m{"name": "snmp-v3-readonly", "kind": "snmp-v3", "username": "nm-monitor", "secret": canary, "params": m{"auth": "SHA-256", "priv": "AES-128"}})
	p2 := o.Write("POST", "/vault/profiles", m{"name": "ssh-ops", "kind": "ssh", "username": "ops", "secret": "ssh-pw-12345"})
	if p1.Status != 201 || p2.Status != 201 || strings.Contains(p1.Raw, canary) {
		t.Fatalf("create: %d %d %s", p1.Status, p2.Status, p1.Raw)
	}
	if r := o.Write("POST", "/vault/profiles", m{"name": "SNMP-v3-readonly", "kind": "snmp-v3", "secret": "x"}); r.Status != 201 && r.Status != 409 {
		t.Fatalf("name check: %d", r.Status)
	}
	o.Write("POST", "/vault/profiles/reorder", m{"ids": []string{p2.Body["id"].(string), p1.Body["id"].(string)}})
	l := o.Get("/vault/profiles")
	items := l.Body["items"].([]any)
	if items[0].(m)["name"] != "ssh-ops" || strings.Contains(l.Raw, canary) {
		t.Fatalf("order and secrecy: %s", l.Raw)
	}
	sec, err := svc.ProfileSecret(context.Background(), uuid.MustParse(p1.Body["id"].(string)), "scan")
	if err != nil || sec.Reveal() != canary {
		t.Fatalf("collectors read profile secrets: %v", err)
	}
	if r := app.User("Viewer", "all").Write("POST", "/vault/profiles", m{"name": "x", "kind": "ssh", "secret": "y"}); r.Status != 403 {
		t.Fatalf("viewer: %d", r.Status)
	}
	if r := o.Write("DELETE", "/vault/profiles/"+p2.Body["id"].(string), nil); r.Status != 204 {
		t.Fatalf("delete: %d", r.Status)
	}
}

func TestKEKRotationMovesEverythingAndIsRepeatable(t *testing.T) {
	app, svc := newVault(t)
	o := app.Owner
	n := node(t, o, "sw", "")
	id := cred(t, o, n, m{"label": "a", "kind": "ssh", "secret": canary}).Body["id"].(string)
	o.Write("POST", "/credentials/"+id+"/rotate", m{"secret": canary + "-2"})
	o.Write("POST", "/vault/profiles", m{"name": "p", "kind": "ssh", "secret": "profile-pw-123"})
	newKEK, _ := crypto.GenerateKEK()
	moved, err := svc.RotateKEK(context.Background(), app.KEK, newKEK, nil)
	if err != nil || moved != 5 { // 1 credential + 2 versions + 1 profile + 1 authenticator secret
		t.Fatalf("moved %d: %v", moved, err)
	}
	var stale int
	_ = app.Pool.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM credentials WHERE convert_from(secret,'UTF8')::jsonb->>'kek' <> $1) + (SELECT count(*) FROM credential_versions WHERE convert_from(secret,'UTF8')::jsonb->>'kek' <> $1) + (SELECT count(*) FROM credential_profiles WHERE convert_from(secret,'UTF8')::jsonb->>'kek' <> $1)`, newKEK.ID).Scan(&stale)
	if stale != 0 {
		t.Fatalf("%d envelopes still on the old key", stale)
	}
	again, err := svc.RotateKEK(context.Background(), app.KEK, newKEK, nil)
	if err != nil || again != 0 {
		t.Fatalf("a second run must find nothing to move: %d %v", again, err)
	}
	fresh := vault.New(app.Pool, newKEK, app.Identity, app.Clock)
	if sec, err := fresh.Use(context.Background(), uuid.MustParse(id), "after rotation"); err != nil || sec.Reveal() != canary+"-2" {
		t.Fatalf("the new key opens the data: %v", err)
	}
	if _, err := svc.Use(context.Background(), uuid.MustParse(id), "old key"); err == nil {
		t.Fatal("the old key must no longer open it")
	}
}

func TestHealthRevealReasonsAndProfileEditAndTest(t *testing.T) {
	app, svc := newVault(t)
	o := app.Owner
	n := node(t, o, "sim-health", "")
	weak := cred(t, o, n, m{"label": "weak one", "kind": "web", "secret": "short"})
	a := cred(t, o, n, m{"label": "reused a", "kind": "web", "secret": "Str0ng-Reused-Pass!word"})
	b := cred(t, o, n, m{"label": "reused b", "kind": "api", "secret": "Str0ng-Reused-Pass!word"})
	fine := cred(t, o, n, m{"label": "fine", "kind": "web", "secret": "Another-Str0ng-Pass!word"})
	if weak.Status != 201 || a.Status != 201 || b.Status != 201 || fine.Status != 201 {
		t.Fatalf("create: %s %s", weak.Raw, fine.Raw)
	}
	want := map[string]string{"weak one": "weak", "reused a": "reused", "reused b": "reused", "fine": ""}
	l := o.Get("/nodes/" + n + "/credentials")
	for _, it := range l.Body["items"].([]any) {
		c := it.(m)
		h := ""
		for _, x := range c["health"].([]any) {
			h += x.(string)
		}
		if h != want[c["label"].(string)] {
			t.Fatalf("health of %v is %q: %s", c["label"], h, l.Raw)
		}
	}
	if strings.Contains(l.Raw, "Reused-Pass") {
		t.Fatalf("health must not leak a secret: %s", l.Raw)
	}

	id := fine.Body["id"].(string)
	o.Write("POST", "/credentials/"+id+"/reveal", m{"reason": "first reason", "totp_code": app.OwnerCode()})
	rr := o.Get("/me/reveal-reasons")
	if items := rr.Body["items"].([]any); rr.Status != 200 || len(items) != 1 || items[0] != "first reason" {
		t.Fatalf("reveal reasons: %d %s", rr.Status, rr.Raw)
	}
	if r := app.User("Viewer", "all").Get("/me/reveal-reasons"); r.Status != 403 {
		t.Fatalf("a Viewer has no reveal reasons: %d", r.Status)
	}

	p := o.Write("POST", "/vault/profiles", m{"name": "lab-ssh", "kind": "ssh", "username": "ops", "secret": canary, "params": m{"enabled": true}})
	pid := p.Body["id"].(string)
	up := o.Write("PATCH", "/vault/profiles/"+pid, m{"name": "lab-ssh-2", "params": m{"enabled": false}, "secret": "new-" + canary})
	if up.Status != 200 || up.Body["name"] != "lab-ssh-2" || up.Body["params"].(m)["enabled"] != false || strings.Contains(up.Raw, canary) {
		t.Fatalf("patch: %d %s", up.Status, up.Raw)
	}
	sec, _ := svc.ProfileSecret(context.Background(), uuid.MustParse(pid), "test")
	if sec.Reveal() != "new-"+canary {
		t.Fatalf("the secret was not replaced")
	}
	if r := o.Write("PATCH", "/vault/profiles/"+pid, m{"name": ""}); r.Status != 422 {
		t.Fatalf("empty name: %d", r.Status)
	}
	if r := app.User("Viewer", "all").Write("PATCH", "/vault/profiles/"+pid, m{"name": "x"}); r.Status != 403 {
		t.Fatalf("viewer: %d", r.Status)
	}
	entries, _, _ := audit.List(context.Background(), app.Pool, audit.Filter{ActionLike: "profile."})
	raw, _ := json.Marshal(entries)
	if !strings.Contains(string(raw), "profile.updated") || strings.Contains(string(raw), canary) {
		t.Fatalf("audit must record the edit, never the secret: %s", raw)
	}
	if r := o.Write("POST", "/credential-profiles/"+pid+"/test", m{"address": "not-an-ip"}); r.Status != 422 {
		t.Fatalf("bad address: %d %s", r.Status, r.Raw)
	}
	lab := status.NewLab()
	svc.Prober = lab
	if r := o.Write("POST", "/credential-profiles/"+pid+"/test", m{"address": "10.99.0.5"}); r.Status != 200 || r.Body["result"] != "passed" {
		t.Fatalf("reachable: %d %s", r.Status, r.Raw)
	}
	lab.SetDown("10.99.0.6", true)
	if r := o.Write("POST", "/credential-profiles/"+pid+"/test", m{"address": "10.99.0.6"}); r.Status != 200 || r.Body["result"] != "failed" || r.Body["reason"] != "timeout" {
		t.Fatalf("unreachable must say so in a code the page can explain: %d %s", r.Status, r.Raw)
	}
	hv := o.Write("POST", "/vault/profiles", m{"name": "esxi", "kind": "hypervisor-api", "secret": "x"})
	if r := o.Write("POST", "/credential-profiles/"+hv.Body["id"].(string)+"/test", m{"address": "10.0.0.1"}); r.Status != 422 {
		t.Fatalf("hypervisor profiles are tested elsewhere: %d %s", r.Status, r.Raw)
	}
}
