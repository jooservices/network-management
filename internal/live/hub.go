// Package live pushes changes to open screens over one WebSocket: a client subscribes to topics and receives events for the
// ones it is allowed to see. The topic list below is the single list for v1; a new topic is added here first.
package live

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/events"
	"github.com/jooservices/network-management/internal/status"
)

// MaxTopics is how many topics one connection may follow.
const MaxTopics = 500

// maxAge ends a connection so the client re-authenticates (sessions and tokens can be revoked at any time).
const maxAge = time.Hour

type topicRule struct {
	prefix     string // "status.node." matches status.node.<id> and status.node.*
	exact      string // "status.summary"
	permission string
	scoped     bool // events carry a zone and are filtered to the caller's zones
}

var rules = []topicRule{
	{prefix: "status.node.", permission: "node.read", scoped: true},
	{exact: "status.summary", permission: "node.read"},
	{prefix: "inventory.node.", permission: "node.read", scoped: true},
	{exact: "hypervisor.sync", permission: "node.read"},
	{prefix: "discovery.run.", permission: "discovery.read"},
	{exact: "discovery.candidates", permission: "discovery.read"},
	{prefix: "discovery.probe.", permission: "discovery.run"},
	{prefix: "snmp.explore.", permission: "discovery.snmp_explore"},
	{prefix: "import.", permission: "node.write"},
}

func ruleFor(topic string) (topicRule, bool) {
	for _, r := range rules {
		if (r.exact != "" && topic == r.exact) || (r.prefix != "" && strings.HasPrefix(topic, r.prefix) && len(topic) > len(r.prefix)) {
			return r, true
		}
	}
	return topicRule{}, false
}

func can(p *identity.Principal, perm string) bool {
	for _, g := range p.Grants {
		if g.Permissions[perm] {
			return true
		}
	}
	return false
}

// Hub fans events out to connections.
type Hub struct {
	pool    zoneLookup
	bus     *events.Bus
	summary func(context.Context, *identity.Principal) (map[string]any, error)
	log     *slog.Logger
	origins []string
	mu      sync.Mutex
	conns   map[*conn]struct{}
	seq     map[string]int64
	zoneOf  map[string]string
	dirty   atomic.Bool // something changed that the status.summary of connections depends on
}

type zoneLookup interface {
	NodeZone(ctx context.Context, id string) (string, bool)
}

// New returns a Hub. origins are the host names browsers may connect from (the configured public URL); when empty only the
// server's own host is accepted. summary computes the status.summary payload for one person.
func New(zones zoneLookup, bus *events.Bus, summary func(context.Context, *identity.Principal) (map[string]any, error), origins []string, log *slog.Logger) *Hub {
	if log == nil {
		log = slog.Default()
	}
	return &Hub{pool: zones, bus: bus, summary: summary, origins: origins, log: log, conns: map[*conn]struct{}{}, seq: map[string]int64{}, zoneOf: map[string]string{}}
}

type conn struct {
	h      *Hub
	ws     *websocket.Conn
	p      *identity.Principal
	out    chan []byte
	mu     sync.Mutex
	topics map[string]struct{}
	last   string // last status.summary sent
}

type clientMsg struct {
	Type   string   `json:"type"`
	ID     string   `json:"id"`
	Topics []string `json:"topics"`
}

func (c *conn) send(v any) {
	b, _ := json.Marshal(v)
	select {
	case c.out <- b:
	default: // a client that cannot keep up is dropped rather than slowing everyone down
		c.ws.Close(websocket.StatusPolicyViolation, "too slow")
	}
}

func (c *conn) wants(topic string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.topics[topic]; ok {
		return true
	}
	if i := strings.LastIndex(topic, "."); i > 0 {
		_, ok := c.topics[topic[:i+1]+"*"]
		return ok
	}
	return false
}

func (c *conn) subscribe(id string, topics []string, add bool) {
	failed := false
	for _, t := range topics {
		if !add {
			c.mu.Lock()
			delete(c.topics, t)
			c.mu.Unlock()
			continue
		}
		r, ok := ruleFor(t)
		switch {
		case !ok:
			c.send(m{"type": "error", "id": id, "code": "unknown_topic", "topic": t})
			failed = true
		case !can(c.p, r.permission):
			c.send(m{"type": "error", "id": id, "code": "forbidden", "topic": t})
			failed = true
		default:
			if t == "status.summary" {
				c.last = ""
				c.h.dirty.Store(true) // send the current summary right away
			}
			c.mu.Lock()
			if _, have := c.topics[t]; !have && len(c.topics) >= MaxTopics {
				c.mu.Unlock()
				c.send(m{"type": "error", "id": id, "code": "too_many_topics", "topic": t})
				failed = true
				continue
			}
			c.topics[t] = struct{}{}
			c.mu.Unlock()
		}
	}
	if !failed {
		c.send(m{"type": "ack", "id": id})
	}
}

type m = map[string]any

// emit delivers one event on a concrete topic to the connections that follow it and may see it.
func (h *Hub) emit(topic, zone string, data any) {
	r, ok := ruleFor(topic)
	if !ok {
		return
	}
	h.mu.Lock()
	h.seq[topic]++
	seq := h.seq[topic]
	cs := make([]*conn, 0, len(h.conns))
	for c := range h.conns {
		cs = append(cs, c)
	}
	h.mu.Unlock()
	msg := m{"type": "event", "topic": topic, "seq": seq, "at": time.Now().UTC().Format(time.RFC3339), "data": data}
	for _, c := range cs {
		if !c.wants(topic) || !can(c.p, r.permission) {
			continue
		}
		if r.scoped && zone != "" && !c.p.CanIn(r.permission, zone) {
			continue
		}
		c.send(msg)
	}
}

func (h *Hub) zone(ctx context.Context, nodeID string) string {
	h.mu.Lock()
	z, ok := h.zoneOf[nodeID]
	h.mu.Unlock()
	if ok {
		return z
	}
	z, _ = h.pool.NodeZone(ctx, nodeID)
	h.mu.Lock()
	if len(h.zoneOf) > 20000 {
		h.zoneOf = map[string]string{}
	}
	h.zoneOf[nodeID] = z
	h.mu.Unlock()
	return z
}

// Run listens to the bus and sends the periodic summary until ctx ends.
func (h *Hub) Run(ctx context.Context) {
	var in <-chan events.Event
	if h.bus != nil {
		sub := h.bus.Subscribe(2048, status.EventStatusChanged, "node.changed")
		defer sub.Close()
		in = sub.C
	}
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case ev := <-in:
			switch p := ev.Payload.(type) {
			case status.StatusChanged:
				h.emit("status.node."+p.NodeID, h.zone(ctx, p.NodeID), p)
				h.dirty.Store(true)
			case map[string]any:
				if id, _ := p["id"].(string); id != "" {
					h.emit("inventory.node."+id, h.zone(ctx, id), p)
				}
				h.dirty.Store(true)
			}
		case <-tick.C:
			if h.dirty.CompareAndSwap(true, false) {
				h.pushSummaries(ctx)
			}
		}
	}
}

func (h *Hub) pushSummaries(ctx context.Context) {
	h.mu.Lock()
	cs := make([]*conn, 0, len(h.conns))
	for c := range h.conns {
		cs = append(cs, c)
	}
	h.mu.Unlock()
	for _, c := range cs {
		if !c.wants("status.summary") || h.summary == nil {
			continue
		}
		s, err := h.summary(ctx, c.p)
		if err != nil {
			continue
		}
		b, _ := json.Marshal(s)
		if string(b) == c.last {
			continue
		}
		c.last = string(b)
		h.mu.Lock()
		h.seq["status.summary"]++
		seq := h.seq["status.summary"]
		h.mu.Unlock()
		c.send(m{"type": "event", "topic": "status.summary", "seq": seq, "at": time.Now().UTC().Format(time.RFC3339), "data": s})
	}
}

func (h *Hub) originOK(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true // not a browser: scripts authenticate with a token
	}
	u, err := url.Parse(o)
	if err != nil {
		return false
	}
	if len(h.origins) == 0 {
		return strings.EqualFold(u.Host, r.Host)
	}
	for _, a := range h.origins {
		if strings.EqualFold(u.Host, a) {
			return true
		}
	}
	return false
}

// Handler serves GET /ws. Mount it behind the sign-in check. A script may send its API token as the sub-protocol
// "bearer.<token>" (never in the query string); the identity middleware must be told with BearerFromSubprotocol first.
func (h *Hub) Handler() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p := identity.PrincipalFrom(r.Context())
		if p == nil {
			http.Error(w, "unauthenticated", http.StatusUnauthorized)
			return
		}
		if !h.originOK(r) {
			http.Error(w, "origin not allowed", http.StatusForbidden)
			return
		}
		opts := &websocket.AcceptOptions{InsecureSkipVerify: true} // the Origin check above replaces the library's
		if sp := offeredBearer(r); sp != "" {
			opts.Subprotocols = []string{sp}
		}
		ws, err := websocket.Accept(w, r, opts)
		if err != nil {
			return
		}
		c := &conn{h: h, ws: ws, p: p, out: make(chan []byte, 256), topics: map[string]struct{}{}}
		h.mu.Lock()
		h.conns[c] = struct{}{}
		h.mu.Unlock()
		ctx, cancel := context.WithTimeout(r.Context(), maxAge)
		defer func() {
			cancel()
			h.mu.Lock()
			delete(h.conns, c)
			h.mu.Unlock()
			_ = ws.CloseNow()
		}()
		go func() {
			for {
				select {
				case <-ctx.Done():
					return
				case b := <-c.out:
					wctx, wc := context.WithTimeout(ctx, 10*time.Second)
					err := ws.Write(wctx, websocket.MessageText, b)
					wc()
					if err != nil {
						cancel()
						return
					}
				}
			}
		}()
		ws.SetReadLimit(64 << 10)
		for {
			_, data, err := ws.Read(ctx)
			if err != nil {
				return
			}
			var msg clientMsg
			if json.Unmarshal(data, &msg) != nil {
				continue
			}
			switch msg.Type {
			case "subscribe":
				c.subscribe(msg.ID, msg.Topics, true)
			case "unsubscribe":
				c.subscribe(msg.ID, msg.Topics, false)
			case "ping":
				c.send(m{"type": "pong"})
			}
		}
	}
}

func offeredBearer(r *http.Request) string {
	for _, h := range r.Header.Values("Sec-WebSocket-Protocol") {
		for _, s := range strings.Split(h, ",") {
			if s = strings.TrimSpace(s); strings.HasPrefix(s, "bearer.") {
				return s
			}
		}
	}
	return ""
}

// BearerFromSubprotocol turns "Sec-WebSocket-Protocol: bearer.<token>" into an Authorization header so the normal sign-in
// middleware accepts the token. Put it in front of the identity middleware on the /ws route.
func BearerFromSubprotocol(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if sp := offeredBearer(r); sp != "" && r.Header.Get("Authorization") == "" {
			r2 := r.Clone(r.Context())
			r2.Header.Set("Authorization", "Bearer "+strings.TrimPrefix(sp, "bearer."))
			r = r2
		}
		next.ServeHTTP(w, r)
	})
}

// Routes mounts GET /ws inside the identity-protected group.
func (h *Hub) Routes(r chi.Router) { r.Get("/ws", h.Handler()) }
