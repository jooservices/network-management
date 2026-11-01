package topology

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

type layoutPositionInput struct {
	X *float64 `json:"x"`
	Y *float64 `json:"y"`
}

func hasAny(p *identity.Principal, perm string) bool {
	if p == nil {
		return false
	}
	for _, grant := range p.Grants {
		if grant.Permissions[perm] {
			return true
		}
	}
	return false
}

func needs(perm string, h func(http.ResponseWriter, *http.Request, *identity.Principal)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p := identity.PrincipalFrom(r.Context())
		if !hasAny(p, perm) {
			apierr.Write(w, apierr.Forbidden)
			return
		}
		h(w, r, p)
	}
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<20)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		badBody(w)
		return false
	}
	var extra any
	if err := dec.Decode(&extra); err != io.EOF {
		badBody(w)
		return false
	}
	return true
}

func badBody(w http.ResponseWriter) {
	nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", "Send valid JSON with only the documented fields.")
}

func fail(w http.ResponseWriter, err error) { apierr.Write(w, err) }

func graphFilter(r *http.Request) Filter {
	q := r.URL.Query()
	return Filter{
		Zone:          q.Get("zone"),
		Type:          q.Get("type"),
		Status:        q.Get("status"),
		Tag:           q.Get("tag"),
		Group:         q.Get("group"),
		IncludeHidden: q.Get("include_hidden") == "true",
	}
}

func matchesETag(header, etag string) bool {
	for _, candidate := range strings.Split(header, ",") {
		candidate = strings.TrimSpace(candidate)
		if candidate == "*" || candidate == etag {
			return true
		}
	}
	return false
}

// Routes mounts topology endpoints inside a group that requires a signed-in user.
func (a *API) Routes(r chi.Router) {
	r.Route("/topology", func(t chi.Router) {
		t.Get("/graph", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
			graph, err := a.Graph(r.Context(), p, graphFilter(r))
			if err != nil {
				fail(w, err)
				return
			}
			body, err := json.Marshal(graph)
			if err != nil {
				fail(w, err)
				return
			}
			body = append(body, '\n')
			sum := sha256.Sum256(body)
			etag := `"` + hex.EncodeToString(sum[:]) + `"`
			w.Header().Set("ETag", etag)
			if matchesETag(r.Header.Get("If-None-Match"), etag) {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write(body)
		}))
		t.Get("/path", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
			q := r.URL.Query()
			v := &apierr.Validation{}
			from, to := strings.TrimSpace(q.Get("from")), strings.TrimSpace(q.Get("to"))
			if from == "" {
				v.Add("from", "field_required", "Choose a starting node.")
			}
			if to == "" {
				v.Add("to", "field_required", "Choose a destination node.")
			}
			if !v.Empty() {
				fail(w, v)
				return
			}
			path, err := a.ShortestPath(r.Context(), p, from, to)
			if err != nil {
				fail(w, err)
				return
			}
			nhttp.WriteJSON(w, http.StatusOK, path)
		}))
		t.Get("/links/{id}", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
			d, err := a.LinkDetail(r.Context(), p, chi.URLParam(r, "id"))
			if err != nil {
				fail(w, err)
				return
			}
			nhttp.WriteJSON(w, http.StatusOK, d)
		}))
		t.Get("/neighbours/{id}", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
			depthText := strings.TrimSpace(r.URL.Query().Get("depth"))
			depth, err := strconv.Atoi(depthText)
			if depthText == "" || err != nil || depth < 1 || depth > 3 {
				fail(w, apierr.Field("depth", "field_invalid", "Depth must be between 1 and 3."))
				return
			}
			graph, err := a.Neighbours(r.Context(), p, chi.URLParam(r, "id"), depth)
			if err != nil {
				fail(w, err)
				return
			}
			nhttp.WriteJSON(w, http.StatusOK, map[string]any{"root": chi.URLParam(r, "id"), "depth": depth, "nodes": graph.Nodes, "links": graph.Links})
		}))
		t.Get("/layouts", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
			layouts, err := a.Layouts(r.Context(), p)
			if err != nil {
				fail(w, err)
				return
			}
			nhttp.WriteJSON(w, http.StatusOK, map[string]any{"items": layouts})
		}))
		t.Post("/layouts", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
			var in struct {
				Name      string                         `json:"name"`
				Positions map[string]layoutPositionInput `json:"positions"`
			}
			if !decodeBody(w, r, &in) {
				return
			}
			if in.Positions == nil {
				fail(w, apierr.Field("positions", "field_required", "Send a positions object, which may be empty."))
				return
			}
			positions := make(map[string]Position, len(in.Positions))
			v := &apierr.Validation{}
			for id, pos := range in.Positions {
				if pos.X == nil || pos.Y == nil {
					v.Add("positions."+id, "position_required", "Each position needs x and y coordinates.")
					continue
				}
				positions[id] = Position{X: *pos.X, Y: *pos.Y}
			}
			if !v.Empty() {
				fail(w, v)
				return
			}
			layout, err := a.CreateLayout(r.Context(), p, in.Name, positions)
			if err != nil {
				fail(w, err)
				return
			}
			nhttp.WriteJSON(w, http.StatusCreated, layout)
		}))
		t.Delete("/layouts/{id}", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
			if err := a.DeleteLayout(r.Context(), p, chi.URLParam(r, "id")); err != nil {
				fail(w, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		}))
		t.Post("/layouts/{id}/apply", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
			updated, err := a.ApplyLayout(r.Context(), p, chi.URLParam(r, "id"))
			if err != nil {
				fail(w, err)
				return
			}
			nhttp.WriteJSON(w, http.StatusOK, map[string]any{"layout_id": chi.URLParam(r, "id"), "updated_nodes": updated})
		}))
	})
}

// LinkEvidence is one plain-language reason the map believes a link exists.
type LinkEvidence struct {
	Source     string `json:"source"`
	Text       string `json:"text"`
	Detail     string `json:"detail,omitempty"`
	ObservedAt string `json:"observedAt"`
}

// LinkDetail is the link side-panel payload.
type LinkDetail struct {
	ID          string         `json:"id"`
	Evidence    []LinkEvidence `json:"evidence"`
	Conflict    bool           `json:"conflict"`
	Stale       bool           `json:"stale"`
	FirstSeenAt *string        `json:"first_seen_at"`
	LastSeenAt  *string        `json:"last_seen_at"`
}

// LinkDetail explains a link the caller can see; a deleted or invisible link is not found.
func (a *API) LinkDetail(ctx context.Context, p *identity.Principal, id string) (LinkDetail, error) {
	uid, err := uuid.Parse(id)
	if err != nil {
		return LinkDetail{}, linkNotFound
	}
	var kind, aPort, bPort, aName, bName, aZone, bZone string
	var created time.Time
	err = a.pool.QueryRow(ctx, `
		SELECT l.kind, l.a_port, l.b_port, a.name, b.name, za.name, zb.name, l.created_at
		FROM links l
		JOIN nodes a ON a.id=l.a_node JOIN nodes b ON b.id=l.b_node
		JOIN zones za ON za.id=a.zone_id JOIN zones zb ON zb.id=b.zone_id
		WHERE l.id=$1`, uid).Scan(&kind, &aPort, &bPort, &aName, &bName, &aZone, &bZone, &created)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return LinkDetail{}, linkNotFound
		}
		return LinkDetail{}, err
	}
	if !p.CanIn("node.read", aZone) && !p.CanIn("node.read", bZone) {
		return LinkDetail{}, linkNotFound
	}
	port := func(name, p string) string {
		if p == "" {
			return name
		}
		return name + " port " + p
	}
	at := created.UTC().Format(time.RFC3339)
	ev := LinkEvidence{ObservedAt: at}
	switch kind {
	case "lldp":
		ev.Source, ev.Text = "lldp", "LLDP from "+port(aName, aPort)+" sees "+port(bName, bPort)
	case "fdb":
		ev.Source, ev.Text = "fdb", "MAC address of "+bName+" learned on "+port(aName, aPort)
	case "hypervisor":
		ev.Source, ev.Text = "hypervisor", bName+" runs on "+aName+" according to the hypervisor"
	default:
		ev.Source, ev.Text = "manual", "Added by a person between "+port(aName, aPort)+" and "+port(bName, bPort)
	}
	return LinkDetail{ID: uid.String(), Evidence: []LinkEvidence{ev}, FirstSeenAt: &at, LastSeenAt: &at}, nil
}

var linkNotFound = apierr.New(http.StatusNotFound, "link_not_found", "This link no longer exists", "It may have been deleted.")
