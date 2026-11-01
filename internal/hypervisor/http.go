package hypervisor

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

// Routes mounts the hypervisor endpoints. Mount it inside a group that already requires a signed-in person.
//
//	read (list, status, history)        node.read, any scope
//	sync now                            hypervisor.sync (Owner, Operator)
//	create, edit, delete, test          hypervisor.manage (Owner)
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

	r.Get("/hypervisor/connections", needs("node.read", func(w http.ResponseWriter, r *http.Request, _ *identity.Principal) {
		l, err := s.List(r.Context())
		send(w, 200, map[string]any{"items": l, "types": Types()}, err)
	}))
	r.Post("/hypervisor/connections/test", needs("hypervisor.manage", func(w http.ResponseWriter, r *http.Request, _ *identity.Principal) {
		var in Input
		if !decode(w, r, &in) {
			return
		}
		typ, ep, tls, pin := "", "", "", ""
		if in.Type != nil {
			typ = *in.Type
		}
		if in.Endpoint != nil {
			ep = *in.Endpoint
		}
		if in.TLSMode != nil {
			tls = *in.TLSMode
		}
		if in.TLSPin != nil {
			pin = *in.TLSPin
		}
		res, err := s.Test(r.Context(), typ, ep, tls, pin, in.CredentialID)
		send(w, 200, res, err)
	}))
	r.Post("/hypervisor/connections", needs("hypervisor.manage", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in Input
		if !decode(w, r, &in) {
			return
		}
		c, err := s.Create(r.Context(), p, in)
		if err == nil {
			w.Header().Set("ETag", etag(c.Version))
		}
		send(w, 201, c, err)
	}))
	r.Get("/hypervisor/connections/{id}", needs("node.read", func(w http.ResponseWriter, r *http.Request, _ *identity.Principal) {
		c, err := s.Get(r.Context(), chi.URLParam(r, "id"))
		if err == nil {
			w.Header().Set("ETag", etag(c.Version))
		}
		send(w, 200, c, err)
	}))
	r.Patch("/hypervisor/connections/{id}", needs("hypervisor.manage", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in Input
		if !decode(w, r, &in) {
			return
		}
		v, _ := strconv.Atoi(strings.Trim(strings.TrimSpace(r.Header.Get("If-Match")), `"`))
		c, err := s.Update(r.Context(), p, chi.URLParam(r, "id"), in, v)
		if err == nil {
			w.Header().Set("ETag", etag(c.Version))
		}
		send(w, 200, c, err)
	}))
	r.Delete("/hypervisor/connections/{id}", needs("hypervisor.manage", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.Delete(r.Context(), p, chi.URLParam(r, "id"), r.URL.Query().Get("vms")); err != nil {
			apierr.Write(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	r.Post("/hypervisor/connections/{id}/test", needs("hypervisor.manage", func(w http.ResponseWriter, r *http.Request, _ *identity.Principal) {
		res, err := s.TestSaved(r.Context(), chi.URLParam(r, "id"))
		send(w, 200, res, err)
	}))
	r.Post("/hypervisor/connections/{id}/sync", needs("hypervisor.sync", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		res, err := s.Sync(r.Context(), chi.URLParam(r, "id"), "manual")
		send(w, 200, res, err)
	}))
	r.Get("/hypervisor/connections/{id}/syncs", needs("node.read", func(w http.ResponseWriter, r *http.Request, _ *identity.Principal) {
		if _, err := s.Get(r.Context(), chi.URLParam(r, "id")); err != nil {
			apierr.Write(w, err)
			return
		}
		h, err := s.History(r.Context(), chi.URLParam(r, "id"))
		send(w, 200, map[string]any{"items": h}, err)
	}))
}
