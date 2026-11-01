package live_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/inventory"
	"github.com/jooservices/network-management/internal/live"
	"github.com/jooservices/network-management/internal/platform/apptest"
	"github.com/jooservices/network-management/internal/platform/events"
	"github.com/jooservices/network-management/internal/settings"
	"github.com/jooservices/network-management/internal/status"
)

type m = map[string]any

type rig struct {
	app *apptest.App
	lab *status.LabProber
	eng *status.Engine
	ctx context.Context
}

func newRig(t *testing.T) *rig {
	t.Helper()
	bus := events.New()
	var hub *live.Hub
	app := apptest.New(t, func(api chi.Router, a *apptest.App) {
		inventory.New(a.Pool, bus).Routes(api)
		st := status.NewAPI(a.Pool, a.Clock)
		st.Routes(api)
		settings.New(a.Pool).Routes(api)
		hub = live.New(st, bus, st.Summary, nil, nil)
		hub.Routes(api)
	})
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go hub.Run(ctx)
	lab := status.NewLab()
	return &rig{app: app, lab: lab, eng: status.NewEngine(app.Pool, lab, bus, settings.New(app.Pool), nil, app.Clock), ctx: ctx}
}

func (r *rig) dial(t *testing.T, c *apptest.Client, hdr http.Header) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	if hdr == nil {
		hdr = http.Header{}
	}
	var cookies []string
	for k, v := range c.Cookies {
		cookies = append(cookies, k+"="+v)
	}
	if len(cookies) > 0 {
		hdr.Set("Cookie", strings.Join(cookies, "; "))
	}
	ctx, cancel := context.WithTimeout(r.ctx, 5*time.Second)
	defer cancel()
	return websocket.Dial(ctx, "ws"+strings.TrimPrefix(r.app.Server.URL, "http")+"/api/v1/ws", &websocket.DialOptions{HTTPHeader: hdr})
}

func send(t *testing.T, ws *websocket.Conn, v any) {
	t.Helper()
	b, _ := json.Marshal(v)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := ws.Write(ctx, websocket.MessageText, b); err != nil {
		t.Fatal(err)
	}
}

func recv(t *testing.T, ws *websocket.Conn) m {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, b, err := ws.Read(ctx)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	var out m
	_ = json.Unmarshal(b, &out)
	return out
}

func noMessage(t *testing.T, ws *websocket.Conn) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 700*time.Millisecond)
	defer cancel()
	if _, b, err := ws.Read(ctx); err == nil {
		t.Fatalf("unexpected message: %s", b)
	}
}

func (r *rig) node(t *testing.T, name, ip, zone string) string {
	body := m{"name": name, "type": "server", "ips": []string{ip}}
	if zone != "" {
		r.app.Owner.Write("POST", "/zones", m{"name": zone})
		body["zone"] = zone
	}
	res := r.app.Owner.Write("POST", "/nodes", body)
	if res.Status != 201 {
		t.Fatalf("node: %d %s", res.Status, res.Raw)
	}
	return res.Body["id"].(string)
}

func (r *rig) round(t *testing.T) {
	r.app.Now = r.app.Now.Add(31 * time.Second)
	if _, err := r.eng.Round(r.ctx); err != nil {
		t.Fatal(err)
	}
}

func TestSubscribeAckErrorsAndPing(t *testing.T) {
	r := newRig(t)
	ws, _, err := r.dial(t, r.app.Owner, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	send(t, ws, m{"type": "ping"})
	if got := recv(t, ws); got["type"] != "pong" {
		t.Fatalf("pong: %v", got)
	}
	send(t, ws, m{"type": "subscribe", "id": "r1", "topics": []string{"status.node.*", "inventory.node.*"}})
	if got := recv(t, ws); got["type"] != "ack" || got["id"] != "r1" {
		t.Fatalf("ack: %v", got)
	}
	send(t, ws, m{"type": "subscribe", "id": "r2", "topics": []string{"nope.topic"}})
	if got := recv(t, ws); got["type"] != "error" || got["code"] != "unknown_topic" || got["topic"] != "nope.topic" || got["id"] != "r2" {
		t.Fatalf("unknown topic: %v", got)
	}
	var many []string
	for i := 0; i < live.MaxTopics+1; i++ {
		many = append(many, "status.node."+strconv.Itoa(i))
	}
	send(t, ws, m{"type": "subscribe", "id": "r3", "topics": many})
	var code string
	for i := 0; i < 3; i++ { // the 499 that still fit are accepted silently; the overflow is reported
		g := recv(t, ws)
		if g["type"] == "error" {
			code = g["code"].(string)
			break
		}
	}
	if code != "too_many_topics" {
		t.Fatalf("limit of %d topics: %q", live.MaxTopics, code)
	}
}

func TestStatusEventsArriveInOrderAndRespectPermissionAndScope(t *testing.T) {
	r := newRig(t)
	owner, _, err := r.dial(t, r.app.Owner, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.CloseNow()
	send(t, owner, m{"type": "subscribe", "id": "a", "topics": []string{"status.node.*"}})
	recv(t, owner)
	scoped := r.app.User("Operator", "zone:Servers")
	r.app.Owner.Write("POST", "/zones", m{"name": "Servers"})
	sc, _, err := r.dial(t, scoped, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer sc.CloseNow()
	send(t, sc, m{"type": "subscribe", "id": "b", "topics": []string{"status.node.*"}})
	if got := recv(t, sc); got["type"] != "ack" {
		t.Fatalf("zone-scoped person may follow the wildcard: %v", got)
	}
	viewer, _, _ := r.dial(t, r.app.User("Viewer", "all"), nil)
	defer viewer.CloseNow()
	send(t, viewer, m{"type": "subscribe", "id": "c", "topics": []string{"discovery.probe.1"}})
	if got := recv(t, viewer); got["type"] != "error" || got["code"] != "forbidden" {
		t.Fatalf("a Viewer cannot follow a probe (needs discovery.run): %v", got)
	}
	a := r.node(t, "srv", "10.99.5.1", "Servers")
	b := r.node(t, "rem", "10.98.5.1", "Remote")
	r.round(t)
	seen := map[string]float64{}
	for i := 0; i < 2; i++ {
		ev := recv(t, owner)
		if ev["type"] != "event" || ev["seq"] == nil || ev["at"] == nil {
			t.Fatalf("event shape: %v", ev)
		}
		seen[ev["topic"].(string)] = ev["seq"].(float64)
		if ev["data"].(m)["to"] != "online" {
			t.Fatalf("payload: %v", ev)
		}
	}
	if seen["status.node."+a] == 0 || seen["status.node."+b] == 0 {
		t.Fatalf("both nodes announced: %v", seen)
	}
	ev := recv(t, sc)
	if ev["topic"] != "status.node."+a {
		t.Fatalf("scoped person receives only their zone's node: %v", ev)
	}
	noMessage(t, sc)
	// seq grows per topic
	r.lab.SetDown("10.99.5.1", true)
	for i := 0; i < 3; i++ {
		r.round(t)
	}
	ev2 := recv(t, owner)
	if ev2["topic"] != "status.node."+a || ev2["seq"].(float64) <= seen["status.node."+a] || ev2["data"].(m)["to"] != "offline" {
		t.Fatalf("second event on the topic has a higher seq: %v", ev2)
	}
}

func TestSummaryTopicPushesCurrentAndChangedCounts(t *testing.T) {
	r := newRig(t)
	r.node(t, "srv", "10.99.6.1", "")
	r.round(t)
	ws, _, err := r.dial(t, r.app.Owner, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	send(t, ws, m{"type": "subscribe", "id": "s", "topics": []string{"status.summary"}})
	recv(t, ws) // ack
	first := recv(t, ws)
	if first["topic"] != "status.summary" || first["data"].(m)["online"].(float64) != 1 {
		t.Fatalf("current summary on subscribe: %v", first)
	}
	r.lab.SetDown("10.99.6.1", true)
	for i := 0; i < 3; i++ {
		r.round(t)
	}
	next := recv(t, ws)
	if next["data"].(m)["offline"].(float64) != 1 || next["seq"].(float64) <= first["seq"].(float64) {
		t.Fatalf("summary follows the change: %v", next)
	}
}

func TestAuthOriginAndTokens(t *testing.T) {
	r := newRig(t)
	if _, resp, err := r.dial(t, r.app.NewClient(), nil); err == nil || resp == nil || resp.StatusCode != 401 {
		t.Fatalf("no credentials must be refused with 401: %v %v", err, resp)
	}
	h := http.Header{}
	h.Set("Origin", "https://evil.example")
	if _, resp, err := r.dial(t, r.app.Owner, h); err == nil || resp == nil || resp.StatusCode != 403 {
		t.Fatalf("a foreign Origin must be refused: %v %v", err, resp)
	}
	own := http.Header{}
	own.Set("Origin", r.app.Server.URL)
	if ws, _, err := r.dial(t, r.app.Owner, own); err != nil {
		t.Fatalf("the app's own origin is fine: %v", err)
	} else {
		ws.CloseNow()
	}
	// a script with an API token
	tok := r.app.Owner.Write("POST", "/tokens", m{"name": "ws", "permissions": []string{"node.read"}})
	if tok.Status != 201 {
		t.Fatalf("token: %d %s", tok.Status, tok.Raw)
	}
	th := http.Header{}
	th.Set("Authorization", "Bearer "+tok.Body["token"].(string))
	ws, _, err := r.dial(t, r.app.NewClient(), th)
	if err != nil {
		t.Fatalf("token over WebSocket: %v", err)
	}
	defer ws.CloseNow()
	send(t, ws, m{"type": "subscribe", "id": "t", "topics": []string{"status.node.*", "import.1"}})
	if got := recv(t, ws); got["code"] != "forbidden" || got["topic"] != "import.1" {
		t.Fatalf("the token's list caps what it can follow: %v", got)
	}
}

func TestBearerFromSubprotocol(t *testing.T) {
	var got string
	h := live.BearerFromSubprotocol(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { got = r.Header.Get("Authorization") }))
	req := httptest.NewRequest("GET", "/ws", nil)
	req.Header.Set("Sec-WebSocket-Protocol", "bearer.nmt_abc123, other")
	h.ServeHTTP(httptest.NewRecorder(), req)
	if got != "Bearer nmt_abc123" {
		t.Fatalf("authorization: %q", got)
	}
	got = ""
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/ws", nil))
	if got != "" {
		t.Fatal("nothing to translate")
	}
}
