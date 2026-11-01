package catalog

import (
	"encoding/json"
	"net/http"
	"strconv"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

func parseQuery(r *http.Request) Query {
	v := r.URL.Query()
	lim, _ := strconv.Atoi(v.Get("limit"))
	off, _ := strconv.Atoi(v.Get("cursor"))
	return Query{Q: v.Get("q"), Vendor: v.Get("vendor"), Series: v.Get("series"), Category: v.Get("category"), Source: v.Get("source"),
		NeedsReview: v.Get("needs_review") == "true", Used: v.Get("used") == "true", IncludeRetired: v.Get("include_retired") == "true", Limit: lim, Offset: off}
}

// Routes mounts the catalog endpoints. Mount it inside a group that already requires a signed-in person.
func (s *Service) Routes(r chi.Router) {
	r.Get("/catalog/pack", identity.Require("catalog.read", func(w http.ResponseWriter, r *http.Request) {
		info, err := s.Pack(r.Context())
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, info)
	}))
	for _, kind := range []string{Vendors, Series, Models, Platforms} {
		kind := kind
		r.Get("/catalog/"+kind, identity.Require("catalog.read", func(w http.ResponseWriter, r *http.Request) {
			q := parseQuery(r)
			list, total, err := s.List(r.Context(), kind, q)
			if err != nil {
				apierr.Write(w, err)
				return
			}
			lim := q.Limit
			if lim <= 0 || lim > 500 {
				lim = 50
			}
			next := ""
			if q.Offset+len(list) < total {
				next = strconv.Itoa(q.Offset + len(list))
			}
			_ = lim
			nhttp.WriteJSON(w, 200, map[string]any{"items": nonNil(list), "total": total, "next_cursor": next})
		}))
		r.Get("/catalog/"+kind+"/{id}", identity.Require("catalog.read", func(w http.ResponseWriter, r *http.Request) {
			e, err := s.Get(r.Context(), kind, chi.URLParam(r, "id"))
			if err != nil {
				apierr.Write(w, err)
				return
			}
			nhttp.WriteJSON(w, 200, e)
		}))
		r.Post("/catalog/"+kind, identity.Require("catalog.write", func(w http.ResponseWriter, r *http.Request) {
			var in Input
			r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
			dec := json.NewDecoder(r.Body)
			dec.DisallowUnknownFields()
			if err := dec.Decode(&in); err != nil {
				nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", "Send valid JSON with only the documented fields.")
				return
			}
			e, err := s.Create(r.Context(), identity.PrincipalFrom(r.Context()), kind, in)
			if err != nil {
				apierr.Write(w, err)
				return
			}
			nhttp.WriteJSON(w, 201, e)
		}))
		for _, act := range []struct {
			path   string
			retire bool
		}{{"retire", true}, {"restore", false}} {
			act := act
			r.Post("/catalog/"+kind+"/{id}/"+act.path, identity.Require("catalog.write", func(w http.ResponseWriter, r *http.Request) {
				e, err := s.Retire(r.Context(), identity.PrincipalFrom(r.Context()), kind, chi.URLParam(r, "id"), act.retire)
				if err != nil {
					apierr.Write(w, err)
					return
				}
				nhttp.WriteJSON(w, 200, e)
			}))
		}
	}
}

func nonNil(l []*Entry) []*Entry {
	if l == nil {
		return []*Entry{}
	}
	return l
}
