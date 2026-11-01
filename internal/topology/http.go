package topology

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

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
