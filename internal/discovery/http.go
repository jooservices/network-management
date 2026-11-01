package discovery

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

func hasAny(p *identity.Principal, perm string) bool {
	for _, g := range p.Grants {
		if g.Permissions[perm] {
			return true
		}
	}
	return false
}

// Routes mounts the discovery endpoints inside a group that already requires a signed-in person.
//
//	read targets, runs, queue          discovery.read
//	create, edit, delete targets       discovery.manage
//	run now, cancel, add by IP         discovery.run
//	accept, merge, ignore              discovery.review
//
// Each permission is held in some scope; the zone of the target or candidate then decides (404 when unreadable, 403 when readable only).
func (s *Service) Routes(r chi.Router) {
	needs := func(perm string, h func(w http.ResponseWriter, r *http.Request, p *identity.Principal)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			p := identity.PrincipalFrom(r.Context())
			if p == nil || !hasAny(p, perm) {
				apierr.Write(w, apierr.Forbidden)
				return
			}
			h(w, r, p)
		}
	}
	send := func(w http.ResponseWriter, status int, v any, err error) {
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, status, v)
	}
	decode := func(w http.ResponseWriter, r *http.Request, v any) bool {
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(v); err != nil {
			nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", "Send valid JSON with only the documented fields.")
			return false
		}
		return true
	}
	etag := func(v int) string { return `"` + strconv.Itoa(v) + `"` }

	r.Get("/discovery/targets/suggestions", needs("discovery.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := s.Suggestions(r.Context(), p)
		send(w, 200, map[string]any{"items": v}, err)
	}))
	r.Get("/discovery/targets", needs("discovery.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := s.ListTargets(r.Context(), p)
		send(w, 200, map[string]any{"items": v}, err)
	}))
	r.Post("/discovery/targets", needs("discovery.manage", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in TargetInput
		if !decode(w, r, &in) {
			return
		}
		v, err := s.CreateTarget(r.Context(), p, in)
		if err == nil {
			w.Header().Set("ETag", etag(v.Version))
		}
		send(w, 201, v, err)
	}))
	r.Get("/discovery/targets/{id}", needs("discovery.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := s.GetTarget(r.Context(), p, chi.URLParam(r, "id"))
		if err == nil {
			w.Header().Set("ETag", etag(v.Version))
		}
		send(w, 200, v, err)
	}))
	r.Patch("/discovery/targets/{id}", needs("discovery.manage", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in TargetInput
		if !decode(w, r, &in) {
			return
		}
		raw := strings.Trim(strings.TrimSpace(r.Header.Get("If-Match")), `"`)
		v, _ := strconv.Atoi(raw)
		t, err := s.UpdateTarget(r.Context(), p, chi.URLParam(r, "id"), in, v, raw != "")
		if err == nil {
			w.Header().Set("ETag", etag(t.Version))
		}
		send(w, 200, t, err)
	}))
	r.Delete("/discovery/targets/{id}", needs("discovery.manage", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.DeleteTarget(r.Context(), p, chi.URLParam(r, "id")); err != nil {
			apierr.Write(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	r.Post("/discovery/targets/{id}/run", needs("discovery.run", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := s.StartRun(r.Context(), p, chi.URLParam(r, "id"), "", true)
		send(w, 202, v, err)
	}))
	r.Get("/discovery/targets/{id}/runs", needs("discovery.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := s.ListRuns(r.Context(), p, chi.URLParam(r, "id"))
		send(w, 200, map[string]any{"items": v}, err)
	}))
	r.Get("/discovery/runs", needs("discovery.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := s.ListRuns(r.Context(), p, "")
		send(w, 200, map[string]any{"items": v}, err)
	}))
	r.Get("/discovery/runs/{id}", needs("discovery.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := s.GetRun(r.Context(), p, chi.URLParam(r, "id"))
		send(w, 200, v, err)
	}))
	r.Get("/discovery/runs/{id}/hosts", needs("discovery.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := s.ListHostOutcomes(r.Context(), p, chi.URLParam(r, "id"))
		send(w, 200, map[string]any{"items": v}, err)
	}))
	r.Post("/discovery/runs/{id}/cancel", needs("discovery.run", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := s.CancelRun(r.Context(), p, chi.URLParam(r, "id"))
		send(w, 200, v, err)
	}))
	r.Get("/discovery/candidates", needs("discovery.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		lim, _ := strconv.Atoi(r.URL.Query().Get("limit"))
		off, _ := strconv.Atoi(r.URL.Query().Get("cursor"))
		items, counts, err := s.ListCandidates(r.Context(), p, r.URL.Query().Get("tab"), lim, off)
		send(w, 200, map[string]any{"items": items, "tab_counts": counts}, err)
	}))
	r.Post("/discovery/candidates/{id}/accept", needs("discovery.review", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in AcceptInput
		if r.ContentLength != 0 && !decode(w, r, &in) {
			return
		}
		v, err := s.Accept(r.Context(), p, chi.URLParam(r, "id"), in)
		send(w, 201, v, err)
	}))
	r.Post("/discovery/candidates/{id}/merge", needs("discovery.review", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			NodeID string `json:"node_id"`
		}
		if !decode(w, r, &in) {
			return
		}
		v, err := s.MergeInto(r.Context(), p, chi.URLParam(r, "id"), in.NodeID)
		send(w, 200, v, err)
	}))
	r.Post("/discovery/candidates/{id}/ignore", needs("discovery.review", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			By string `json:"by"`
		}
		if r.ContentLength != 0 && !decode(w, r, &in) {
			return
		}
		v, err := s.Ignore(r.Context(), p, chi.URLParam(r, "id"), in.By)
		send(w, 200, v, err)
	}))
	r.Post("/discovery/candidates/{id}/unignore", needs("discovery.review", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := s.Unignore(r.Context(), p, chi.URLParam(r, "id"))
		send(w, 200, v, err)
	}))
	r.Post("/discovery/probe", needs("discovery.run", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			IP   string `json:"ip"`
			Zone string `json:"zone"`
		}
		if !decode(w, r, &in) {
			return
		}
		v, err := s.Probe(r.Context(), p, in.IP, in.Zone)
		send(w, 200, v, err)
	}))
}
