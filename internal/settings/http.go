package settings

import (
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

type section struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Items []Item `json:"items"`
}

func sectioned(items []Item) map[string]any {
	out := make([]section, 0, len(Sections))
	for _, sec := range Sections {
		s := section{ID: sec.ID, Title: sec.Title, Items: []Item{}}
		for _, it := range items {
			if it.Section == sec.ID {
				s.Items = append(s.Items, it)
			}
		}
		out = append(out, s)
	}
	return map[string]any{"sections": out}
}

// Routes mounts GET and PATCH /settings. Mount it inside a group that already requires a signed-in person.
func (s *Service) Routes(r chi.Router) {
	r.Get("/settings", identity.Require("settings.read", func(w http.ResponseWriter, r *http.Request) {
		items, err := s.All(r.Context())
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, sectioned(items))
	}))
	r.Patch("/settings", identity.Require("settings.write", func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Values map[string]any `json:"values"`
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		dec := json.NewDecoder(r.Body)
		dec.DisallowUnknownFields()
		if err := dec.Decode(&in); err != nil || len(in.Values) == 0 {
			nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", `Send {"values": {"<key>": <value>}}; use null to go back to the default.`)
			return
		}
		items, err := s.Update(r.Context(), identity.PrincipalFrom(r.Context()), in.Values)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, sectioned(items))
	}))
}
