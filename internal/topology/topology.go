// Package topology serves the permission-filtered topology graph and focus queries.
package topology

import (
	"context"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	"github.com/jooservices/network-management/internal/platform/events"
)

// API is the topology read and layout API.
type API struct {
	pool *pgxpool.Pool
	bus  *events.Bus
}

// New returns the topology API.
func New(pool *pgxpool.Pool, bus *events.Bus) *API { return &API{pool: pool, bus: bus} }

// Position is a node's saved map coordinate.
type Position struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// Node is the topology-safe subset of inventory node data.
type Node struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Type     string    `json:"type"`
	Zone     string    `json:"zone"`
	Status   string    `json:"status"`
	Flags    []string  `json:"flags"`
	Position *Position `json:"position"`
	Group    string    `json:"group"`
}

// Link connects two visible nodes.
type Link struct {
	ID         string  `json:"id"`
	A          string  `json:"a"`
	B          string  `json:"b"`
	APort      string  `json:"a_port"`
	BPort      string  `json:"b_port"`
	Kind       string  `json:"kind"`
	Speed      string  `json:"speed"`
	Confidence float32 `json:"confidence"`
	Down       bool    `json:"down"`
	Hidden     bool    `json:"hidden"`
	Confirmed  bool    `json:"confirmed"`
	Locked     bool    `json:"locked"`
}

// Graph is the induced graph over the caller-visible nodes matching the filters.
type Graph struct {
	Nodes []Node `json:"nodes"`
	Links []Link `json:"links"`
}

// Filter narrows the graph. Group is zone, location or none; an empty value defaults to zone.
type Filter struct {
	Zone          string
	Type          string
	Status        string
	Tag           string
	Group         string
	IncludeHidden bool
}

func statusValid(status string) bool {
	switch status {
	case "online", "degraded", "offline", "unknown", "maintenance":
		return true
	default:
		return false
	}
}

// Graph returns at most two database reads: one for matching nodes and one for links between those nodes.
func (a *API) Graph(ctx context.Context, p *identity.Principal, f Filter) (Graph, error) {
	group := f.Group
	if group == "" {
		group = "zone"
	}
	if group != "zone" && group != "location" && group != "none" {
		return Graph{}, apierr.Field("group", "field_invalid", "Choose zone, location or none.")
	}
	if f.Status != "" && !statusValid(f.Status) {
		return Graph{}, apierr.Field("status", "field_invalid", "Choose a known node status.")
	}

	zone, typ, status, tag := optionalTrim(f.Zone), optionalTrim(f.Type), optionalTrim(f.Status), optionalTrim(strings.ToLower(f.Tag))
	rows, err := a.pool.Query(ctx, `
		SELECT n.id, n.name, n.type_id, z.name, n.status, n.flags, n.pos_x, n.pos_y,
		       COALESCE(l.name, '')
		FROM nodes n
		JOIN zones z ON z.id=n.zone_id
		LEFT JOIN locations l ON l.id=n.location_id
		WHERE n.archived_at IS NULL
		  AND ($1::text IS NULL OR z.name=$1)
		  AND ($2::text IS NULL OR n.type_id=$2)
		  AND ($3::text IS NULL OR n.status=$3)
		  AND ($4::text IS NULL OR $4=ANY(n.tags))
		ORDER BY lower(n.name), n.id`, zone, typ, status, tag)
	if err != nil {
		return Graph{}, err
	}
	out := Graph{Nodes: []Node{}, Links: []Link{}}
	visibleIDs := make([]uuid.UUID, 0)
	for rows.Next() {
		var id uuid.UUID
		var n Node
		var loc string
		var x, y *float64
		if err := rows.Scan(&id, &n.Name, &n.Type, &n.Zone, &n.Status, &n.Flags, &x, &y, &loc); err != nil {
			rows.Close()
			return Graph{}, err
		}
		if !p.CanIn("node.read", n.Zone) {
			continue
		}
		n.ID = id.String()
		if n.Flags == nil {
			n.Flags = []string{}
		}
		if x != nil && y != nil {
			n.Position = &Position{X: *x, Y: *y}
		}
		switch group {
		case "zone":
			n.Group = n.Zone
		case "location":
			n.Group = loc
		}
		visibleIDs = append(visibleIDs, id)
		out.Nodes = append(out.Nodes, n)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return Graph{}, err
	}
	rows.Close()

	links, err := a.pool.Query(ctx, `
		SELECT id, a_node, b_node, a_port, b_port, kind, speed, confidence, down, hidden, confirmed, locked
		FROM links
		WHERE a_node=ANY($1::uuid[]) AND b_node=ANY($1::uuid[]) AND ($2::boolean OR NOT hidden)
		ORDER BY id`, visibleIDs, f.IncludeHidden)
	if err != nil {
		return Graph{}, err
	}
	defer links.Close()
	for links.Next() {
		var id, an, bn uuid.UUID
		var l Link
		if err := links.Scan(&id, &an, &bn, &l.APort, &l.BPort, &l.Kind, &l.Speed, &l.Confidence, &l.Down, &l.Hidden, &l.Confirmed, &l.Locked); err != nil {
			return Graph{}, err
		}
		l.ID, l.A, l.B = id.String(), an.String(), bn.String()
		out.Links = append(out.Links, l)
	}
	return out, links.Err()
}

func optionalTrim(s string) *string {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil
	}
	return &s
}

type edge struct {
	to   string
	link Link
}

func adjacency(g Graph, usableOnly bool) map[string][]edge {
	out := make(map[string][]edge, len(g.Nodes))
	for _, l := range g.Links {
		if usableOnly && (l.Down || l.Hidden) {
			continue
		}
		out[l.A] = append(out[l.A], edge{to: l.B, link: l})
		out[l.B] = append(out[l.B], edge{to: l.A, link: l})
	}
	for id := range out {
		sort.Slice(out[id], func(i, j int) bool {
			if out[id][i].link.ID == out[id][j].link.ID {
				return out[id][i].to < out[id][j].to
			}
			return out[id][i].link.ID < out[id][j].link.ID
		})
	}
	return out
}

type predecessor struct {
	from string
	link Link
}

// shortestPath finds the fewest-hop path. Equal-length paths prefer fewer hypervisor (virtual) links.
func shortestPath(g Graph, from, to string) (Path, bool) {
	if from == to {
		return Path{Nodes: []string{from}, Links: []string{}}, true
	}
	adj := adjacency(g, true)
	distance := map[string]int{from: 0}
	virtuals := map[string]int{from: 0}
	prev := map[string]predecessor{}
	frontier := []string{from}
	for depth := 0; len(frontier) > 0; depth++ {
		sort.Strings(frontier)
		next := make([]string, 0)
		nextSeen := map[string]bool{}
		for _, id := range frontier {
			for _, e := range adj[id] {
				candidate := virtuals[id]
				if e.link.Kind == "hypervisor" {
					candidate++
				}
				d, seen := distance[e.to]
				if !seen {
					distance[e.to] = depth + 1
					virtuals[e.to] = candidate
					prev[e.to] = predecessor{from: id, link: e.link}
				} else if d == depth+1 && candidate < virtuals[e.to] {
					virtuals[e.to] = candidate
					prev[e.to] = predecessor{from: id, link: e.link}
				}
				if !seen && !nextSeen[e.to] {
					nextSeen[e.to] = true
					next = append(next, e.to)
				}
			}
		}
		if distance[to] == depth+1 {
			break
		}
		frontier = next
	}
	if _, ok := distance[to]; !ok {
		return Path{Nodes: []string{}, Links: []string{}}, false
	}
	nodes := []string{to}
	links := []string{}
	for current := to; current != from; {
		p := prev[current]
		links = append(links, p.link.ID)
		current = p.from
		nodes = append(nodes, current)
	}
	reverseStrings(nodes)
	reverseStrings(links)
	return Path{Nodes: nodes, Links: links}, true
}

func reverseStrings(xs []string) {
	for i, j := 0, len(xs)-1; i < j; i, j = i+1, j-1 {
		xs[i], xs[j] = xs[j], xs[i]
	}
}

// Path contains node and link IDs in traversal order.
type Path struct {
	Nodes []string `json:"nodes"`
	Links []string `json:"links"`
}

// ShortestPath returns a shortest path over visible, non-down, non-hidden links.
func (a *API) ShortestPath(ctx context.Context, p *identity.Principal, from, to string) (Path, error) {
	fromID, err := uuid.Parse(from)
	if err != nil {
		return Path{}, apierr.NotFound
	}
	toID, err := uuid.Parse(to)
	if err != nil {
		return Path{}, apierr.NotFound
	}
	g, err := a.Graph(ctx, p, Filter{Group: "none"})
	if err != nil {
		return Path{}, err
	}
	visible := make(map[string]bool, len(g.Nodes))
	for _, n := range g.Nodes {
		visible[n.ID] = true
	}
	if !visible[fromID.String()] || !visible[toID.String()] {
		return Path{}, apierr.NotFound
	}
	path, _ := shortestPath(g, fromID.String(), toID.String())
	return path, nil
}

// Neighbours returns the visible induced subgraph within depth hops of id.
func (a *API) Neighbours(ctx context.Context, p *identity.Principal, id string, depth int) (Graph, error) {
	uid, err := uuid.Parse(id)
	if err != nil {
		return Graph{}, apierr.NotFound
	}
	if depth < 1 || depth > 3 {
		return Graph{}, apierr.Field("depth", "field_invalid", "Depth must be between 1 and 3.")
	}
	g, err := a.Graph(ctx, p, Filter{Group: "none"})
	if err != nil {
		return Graph{}, err
	}
	root := uid.String()
	all := make(map[string]Node, len(g.Nodes))
	for _, n := range g.Nodes {
		all[n.ID] = n
	}
	if _, ok := all[root]; !ok {
		return Graph{}, apierr.NotFound
	}
	adj := adjacency(g, true)
	distance := map[string]int{root: 0}
	frontier := []string{root}
	for d := 1; d <= depth; d++ {
		next := make([]string, 0)
		for _, current := range frontier {
			for _, e := range adj[current] {
				if _, ok := distance[e.to]; ok {
					continue
				}
				distance[e.to] = d
				next = append(next, e.to)
			}
		}
		frontier = next
	}
	out := Graph{Nodes: []Node{}, Links: []Link{}}
	for _, n := range g.Nodes {
		if _, ok := distance[n.ID]; ok {
			out.Nodes = append(out.Nodes, n)
		}
	}
	for _, l := range g.Links {
		if _, aok := distance[l.A]; aok {
			if _, bok := distance[l.B]; bok {
				out.Links = append(out.Links, l)
			}
		}
	}
	return out, nil
}
