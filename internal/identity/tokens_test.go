package identity_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/platform/apptest"
)

type tm = map[string]any

func tokenApp(t *testing.T) *apptest.App {
	t.Helper()
	return apptest.New(t, func(api chi.Router, a *apptest.App) { inventory.New(a.Pool, nil).Routes(api) })
}

func bearer(a *apptest.App, token string) func(method, path string, body any) apptest.Resp {
	c := a.NewClient()
	return func(method, path string, body any) apptest.Resp {
		return c.Do(method, path, body, map[string]string{"Authorization": "Bearer " + token})
	}
}

func mint(t *testing.T, c *apptest.Client, in tm) (string, tm) {
	t.Helper()
	r := c.Write("POST", "/tokens", in)
	if r.Status != 201 {
		t.Fatalf("create token: %d %s", r.Status, r.Raw)
	}
	return r.Body["token"].(string), r.Body["details"].(map[string]any)
}

func TestTokenLifecycle(t *testing.T) {
	app := tokenApp(t)
	o := app.Owner
	if l := o.Get("/tokens"); l.Status != 200 || len(l.Body["items"].([]any)) != 0 {
		t.Fatalf("empty list: %s", l.Raw)
	}
	value, d := mint(t, o, tm{"name": "grafana", "permissions": []string{"node.read", "audit.read"}})
	if !strings.HasPrefix(value, "nmt_") || len(value) < 30 || d["state"] != "active" || d["expires_at"] == nil || d["prefix"] != value[:8] {
		t.Fatalf("value and details: %s %v", value, d)
	}
	l := o.Get("/tokens")
	if strings.Contains(l.Raw, value) || strings.Contains(l.Raw, "hash") {
		t.Fatalf("the token value is shown once only: %s", l.Raw)
	}
	var stored []byte
	_ = app.Pool.QueryRow(context.Background(), `SELECT hash FROM api_tokens`).Scan(&stored)
	if len(stored) != 32 || strings.Contains(string(stored), "nmt_") {
		t.Fatal("only a sha-256 hash is stored")
	}
	call := bearer(app, value)
	if r := call("GET", "/summary", nil); r.Status != 200 {
		t.Fatalf("token works: %d %s", r.Status, r.Raw)
	}
	if r := call("GET", "/users", nil); r.Status != 403 {
		t.Fatalf("a token cannot exceed its list (users.read not granted): %d", r.Status)
	}
	if r := call("POST", "/nodes", tm{"name": "x", "type": "switch"}); r.Status != 403 {
		t.Fatalf("read-only token cannot write: %d", r.Status)
	}
	var used *time.Time
	var ip string
	_ = app.Pool.QueryRow(context.Background(), `SELECT last_used_at, last_used_ip FROM api_tokens`).Scan(&used, &ip)
	if used == nil || ip == "" {
		t.Fatalf("last use is recorded: %v %q", used, ip)
	}
	if r := o.Write("DELETE", "/tokens/"+d["id"].(string), nil); r.Status != 204 {
		t.Fatalf("revoke: %d", r.Status)
	}
	if r := call("GET", "/summary", nil); r.Status != 401 || r.Code() != "token_revoked" {
		t.Fatalf("revoked tokens stop at once: %d %s", r.Status, r.Raw)
	}
	if o.Get("/tokens").Body["items"].([]any)[0].(tm)["state"] != "revoked" {
		t.Fatal("state shows revoked")
	}
	if r := bearer(app, "nmt_doesnotexist")("GET", "/summary", nil); r.Status != 401 || r.Code() != "token_invalid" {
		t.Fatalf("unknown token: %d %s", r.Status, r.Raw)
	}
	if r := bearer(app, "garbage")("GET", "/summary", nil); r.Status != 401 {
		t.Fatalf("not a token: %d", r.Status)
	}
	entries, _, _ := audit.List(context.Background(), app.Pool, audit.Filter{ActionLike: "token."})
	seen := map[string]bool{}
	for _, e := range entries {
		seen[e.Action] = true
		if strings.Contains(e.TargetName+e.ActorName, value) {
			t.Fatal("the audit log must never hold the token")
		}
	}
	if !seen["token.created"] || !seen["token.revoked"] || !seen["token.rejected"] {
		t.Fatalf("creation, revoke and rejected use are audited: %v", seen)
	}
}

func TestTokenValidation(t *testing.T) {
	app := tokenApp(t)
	o := app.Owner
	for name, in := range map[string]tm{
		"name":                {"permissions": []string{"node.read"}},
		"permissions":         {"name": "x"},
		"permission_not_held": {"name": "x", "permissions": []string{"node.read", "nope.perm"}},
		"expires_in_days":     {"name": "x", "permissions": []string{"node.read"}, "expires_in_days": 400},
		"zone":                {"name": "x", "permissions": []string{"node.read"}, "zone": "Nowhere"},
	} {
		if r := o.Write("POST", "/tokens", in); r.Status != 422 || !strings.Contains(r.Raw, name) {
			t.Errorf("%s: %d %s", name, r.Status, r.Raw)
		}
	}
	for _, k := range []string{"credential.reveal", "vault.reveal", "vault.admin", "tokens.manage"} {
		if r := o.Write("POST", "/tokens", tm{"name": "x", "permissions": []string{"node.read", k}}); r.Status != 422 || r.Code() != "permission_not_grantable" {
			t.Errorf("%s must not be grantable: %d %s", k, r.Status, r.Raw)
		}
	}
	if _, d := mint(t, o, tm{"name": "forever", "permissions": []string{"node.read"}, "never": true}); d["expires_at"] != nil {
		t.Fatalf("an Owner may create a token without expiry: %v", d)
	}
	op := app.User("Operator", "all")
	if r := op.Write("POST", "/tokens", tm{"name": "x", "permissions": []string{"node.read"}, "never": true}); r.Status != 422 || !strings.Contains(r.Raw, "never") {
		t.Fatalf("only an Owner: %d %s", r.Status, r.Raw)
	}
	if r := op.Write("POST", "/tokens", tm{"name": "x", "permissions": []string{"users.write"}}); r.Status != 422 {
		t.Fatalf("an Operator cannot give what they do not hold: %d %s", r.Status, r.Raw)
	}
	if _, d := mint(t, op, tm{"name": "ci", "permissions": []string{"node.read", "node.write"}}); d["state"] != "active" {
		t.Fatal("an Operator creates tokens")
	}
	if r := app.User("Viewer", "all").Write("POST", "/tokens", tm{"name": "x", "permissions": []string{"node.read"}}); r.Status != 403 {
		t.Fatalf("a Viewer has no tokens.manage: %d", r.Status)
	}
}

func TestTokenNeverExceedsItsOwner(t *testing.T) {
	app := tokenApp(t)
	op := app.User("Operator", "all")
	value, _ := mint(t, op, tm{"name": "ci", "permissions": []string{"node.read", "node.write"}})
	call := bearer(app, value)
	if r := call("POST", "/nodes", tm{"name": "from-token", "type": "switch"}); r.Status != 201 {
		t.Fatalf("token writes while its owner may: %d %s", r.Status, r.Raw)
	}
	// the owner is demoted: the token loses the permission at once
	if _, err := app.Pool.Exec(context.Background(), `UPDATE role_assignments SET role='Viewer' WHERE user_id = (SELECT user_id FROM api_tokens)`); err != nil {
		t.Fatal(err)
	}
	if r := call("POST", "/nodes", tm{"name": "again", "type": "switch"}); r.Status != 403 {
		t.Fatalf("the owner's current permissions cap the token: %d %s", r.Status, r.Raw)
	}
	if r := call("GET", "/summary", nil); r.Status != 200 {
		t.Fatalf("what both allow still works: %d", r.Status)
	}
	if _, err := app.Pool.Exec(context.Background(), `UPDATE users SET state='disabled' WHERE id = (SELECT user_id FROM api_tokens)`); err != nil {
		t.Fatal(err)
	}
	if r := call("GET", "/summary", nil); r.Status != 401 {
		t.Fatalf("a disabled owner's tokens stop working: %d %s", r.Status, r.Raw)
	}
}

func TestTokenZoneScopeExpiryAndNoTokenManagement(t *testing.T) {
	app := tokenApp(t)
	o := app.Owner
	o.Write("POST", "/zones", tm{"name": "Servers"})
	o.Write("POST", "/zones", tm{"name": "Remote"})
	a := o.Write("POST", "/nodes", tm{"name": "srv", "type": "server", "zone": "Servers"}).Body["id"].(string)
	b := o.Write("POST", "/nodes", tm{"name": "rem", "type": "server", "zone": "Remote"}).Body["id"].(string)
	value, _ := mint(t, o, tm{"name": "servers-only", "permissions": []string{"node.read", "node.write"}, "zone": "Servers"})
	call := bearer(app, value)
	if r := call("GET", "/nodes/"+a, nil); r.Status != 200 {
		t.Fatalf("own zone: %d %s", r.Status, r.Raw)
	}
	if r := call("GET", "/nodes/"+b, nil); r.Status != 404 {
		t.Fatalf("other zone is invisible: %d", r.Status)
	}
	if r := call("GET", "/tokens", nil); r.Status != 403 {
		t.Fatalf("tokens cannot manage tokens: %d", r.Status)
	}
	if _, err := app.Pool.Exec(context.Background(), `UPDATE api_tokens SET expires_at = now() - interval '1 minute'`); err != nil {
		t.Fatal(err)
	}
	if r := call("GET", "/nodes/"+a, nil); r.Status != 401 || r.Code() != "token_expired" {
		t.Fatalf("expired: %d %s", r.Status, r.Raw)
	}
	if o.Get("/tokens").Body["items"].([]any)[0].(tm)["state"] != "expired" {
		t.Fatal("state shows expired")
	}
}

func TestListingAndRevokingOthersNeedsUserAdmin(t *testing.T) {
	app := tokenApp(t)
	op := app.User("Operator", "all")
	_, d := mint(t, op, tm{"name": "ci", "permissions": []string{"node.read"}})
	mint(t, app.Owner, tm{"name": "mine", "permissions": []string{"node.read"}})
	if l := op.Get("/tokens"); len(l.Body["items"].([]any)) != 1 || l.Body["items"].([]any)[0].(tm)["name"] != "ci" {
		t.Fatalf("own tokens only: %s", l.Raw)
	}
	if r := op.Get("/tokens?user=all"); r.Status != 403 {
		t.Fatalf("an Operator cannot list everyone's: %d", r.Status)
	}
	all := app.Owner.Get("/tokens?user=all")
	if len(all.Body["items"].([]any)) != 2 || all.Body["items"].([]any)[0].(tm)["owner"] == "" {
		t.Fatalf("an Owner sees all with an owner column: %s", all.Raw)
	}
	if r := app.Owner.Get("/tokens"); len(r.Body["items"].([]any)) != 1 {
		t.Fatal("default listing is own tokens")
	}
	other := app.User("Operator", "all")
	if r := other.Write("DELETE", "/tokens/"+d["id"].(string), nil); r.Status != 404 {
		t.Fatalf("not yours: %d", r.Status)
	}
	if r := app.Owner.Write("DELETE", "/tokens/"+d["id"].(string), nil); r.Status != 204 {
		t.Fatalf("an Owner may revoke any token: %d", r.Status)
	}
	entries, _, _ := audit.List(context.Background(), app.Pool, audit.Filter{ActionLike: "token.revoked"})
	if len(entries) != 1 || entries[0].ActorName != "Viet Vu" {
		t.Fatalf("revoke is audited with the revoking actor: %+v", entries)
	}
}

func TestPreferences(t *testing.T) {
	app := tokenApp(t)
	o := app.Owner
	me := o.Get("/me")
	if me.Body["preferences"].(tm)["theme"] != "system" {
		t.Fatalf("defaults: %s", me.Raw)
	}
	if me.Body["organisation_time_zone"] != "UTC" {
		t.Fatalf("the organisation time zone defaults to UTC: %s", me.Raw)
	}
	r := o.Write("PATCH", "/me/preferences", tm{"theme": "dark", "time_zone": "Asia/Ho_Chi_Minh", "ui": tm{"inventory": tm{"density": "compact"}}})
	if r.Status != 200 || r.Body["theme"] != "dark" || r.Body["time_zone"] != "Asia/Ho_Chi_Minh" {
		t.Fatalf("set: %d %s", r.Status, r.Raw)
	}
	if got := o.Get("/me").Body["preferences"].(tm); got["theme"] != "dark" || got["ui"].(tm)["inventory"] == nil {
		t.Fatalf("stored: %v", got)
	}
	if r := o.Write("PATCH", "/me/preferences", tm{"theme": "dark"}); r.Body["time_zone"] != "Asia/Ho_Chi_Minh" {
		t.Fatalf("only the keys sent change: %s", r.Raw)
	}
	if r := o.Write("PATCH", "/me/preferences", tm{"time_zone": nil}); r.Body["time_zone"] != nil {
		t.Fatalf("null follows the organisation: %s", r.Raw)
	}
	for k, body := range map[string]tm{"theme": {"theme": "neon"}, "time_zone": {"time_zone": "Mars/Base"}, "ui": {"ui": "text"}, "colour": {"colour": "red"}} {
		if r := o.Write("PATCH", "/me/preferences", body); r.Status != 422 || !strings.Contains(r.Raw, k) {
			t.Errorf("%s: %d %s", k, r.Status, r.Raw)
		}
	}
	if other := app.User("Viewer", "all").Get("/me").Body["preferences"].(tm); other["theme"] != "system" {
		t.Fatalf("preferences belong to one person: %v", other)
	}
}

func TestRolesList(t *testing.T) {
	app := tokenApp(t)
	r := app.Owner.Get("/roles")
	items := r.Body["items"].([]any)
	if r.Status != 200 || len(items) != 3 || items[0].(tm)["name"] != "Owner" || items[2].(tm)["name"] != "Viewer" || len(items[0].(tm)["permissions"].([]any)) < 20 {
		t.Fatalf("roles: %d %s", r.Status, r.Raw)
	}
	if app.User("Viewer", "all").Get("/roles").Status != 403 {
		t.Fatal("people who cannot read users cannot read roles")
	}
}

func TestRecoveryCodesCanBeRegeneratedWithAFreshCode(t *testing.T) {
	app := tokenApp(t)
	o := app.Owner
	if r := o.Write("POST", "/me/recovery-codes", tm{"totp_code": "000000"}); r.Status != 422 {
		t.Fatalf("a wrong code is refused: %d %s", r.Status, r.Raw)
	}
	r := o.Write("POST", "/me/recovery-codes", tm{"totp_code": app.OwnerCode()})
	codes, _ := r.Body["recovery_codes"].([]any)
	if r.Status != 200 || len(codes) != 10 {
		t.Fatalf("regenerate: %d %s", r.Status, r.Raw)
	}
	if r.Header.Get("Cache-Control") != "no-store" {
		t.Fatal("codes must not be cached")
	}
}
