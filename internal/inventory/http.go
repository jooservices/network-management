package inventory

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

// needs wraps a handler so only people holding the permission in some scope reach it.
func needs(perm string, h func(http.ResponseWriter, *http.Request, *identity.Principal)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p := identity.PrincipalFrom(r.Context())
		if p == nil || !hasAny(p, perm) {
			apierr.Write(w, apierr.Forbidden)
			return
		}
		h(w, r, p)
	}
}

func body(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 8<<20)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", "Send valid JSON with only the documented fields.")
		return false
	}
	return true
}

// listQuery reads the list filters shared by the node list and the exports.
func listQuery(r *http.Request) Query {
	q := r.URL.Query()
	return Query{Q: q.Get("q"), Zone: q.Get("zone"), Type: q.Get("type"), Status: q.Get("status"), Tag: q.Get("tag"), Archived: q.Get("archived") == "true",
		Sort: q.Get("sort"), Desc: q.Get("dir") == "desc"}
}

func etag(v int) string { return `"` + strconv.Itoa(v) + `"` }

func ifMatch(r *http.Request) int {
	v := strings.Trim(strings.TrimSpace(r.Header.Get("If-Match")), `"`)
	n, _ := strconv.Atoi(v)
	return n
}

func fail(w http.ResponseWriter, err error) { apierr.Write(w, err) }

func sendNode(w http.ResponseWriter, status int, n *Node) {
	w.Header().Set("ETag", etag(n.Version))
	nhttp.WriteJSON(w, status, n)
}

// Routes mounts the inventory endpoints. Mount it inside a group that already requires a signed-in person.
func (s *Service) Routes(r chi.Router) {
	r.Get("/summary", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		sum, err := s.Summary(r.Context(), p)
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, sum)
	}))
	r.Get("/nodes", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		q := r.URL.Query()
		lim, _ := strconv.Atoi(q.Get("limit"))
		off, _ := strconv.Atoi(q.Get("cursor"))
		qq := listQuery(r)
		qq.Offset, qq.Limit = off, lim
		list, total, err := s.List(r.Context(), p, qq)
		if err != nil {
			fail(w, err)
			return
		}
		if lim <= 0 || lim > 500 {
			lim = 50
		}
		next := ""
		if off+len(list) < total {
			next = strconv.Itoa(off + len(list))
		}
		nhttp.WriteJSON(w, 200, map[string]any{"items": list, "total": total, "next_cursor": next})
	}))
	r.Post("/nodes", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in NodeInput
		if !body(w, r, &in) {
			return
		}
		n, err := s.Create(r.Context(), p, in, SourceManual)
		if err != nil {
			fail(w, err)
			return
		}
		w.Header().Set("Location", "/api/v1/nodes/"+n.ID)
		sendNode(w, 201, n)
	}))
	export := needs("export", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if r.URL.Query().Get("format") == "json" {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Content-Disposition", `attachment; filename="network-management.json"`)
			if err := s.ExportJSON(r.Context(), p, w, listQuery(r)); err != nil {
				fail(w, err)
			}
			return
		}
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="network-management-devices.csv"`)
		if err := s.ExportCSV(r.Context(), p, w, listQuery(r)); err != nil {
			fail(w, err)
		}
	})
	r.Get("/nodes/export", export)
	r.Get("/nodes/export.csv", export)
	r.Post("/nodes/import", needs("import", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			Format string `json:"format"`
			Data   string `json:"data"`
			Apply  bool   `json:"apply"`
		}
		if !body(w, r, &in) {
			return
		}
		var res *ImportResult
		var err error
		if in.Apply {
			res, err = s.ApplyImport(r.Context(), p, in.Format, []byte(in.Data))
		} else {
			res, err = s.CheckImport(r.Context(), p, in.Format, []byte(in.Data))
		}
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, res)
	}))
	r.Get("/nodes/{id}", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		n, err := s.Get(r.Context(), p, chi.URLParam(r, "id"))
		if err != nil {
			fail(w, err)
			return
		}
		sendNode(w, 200, n)
	}))
	r.Patch("/nodes/{id}", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in NodeInput
		if !body(w, r, &in) {
			return
		}
		n, err := s.Update(r.Context(), p, chi.URLParam(r, "id"), in, ifMatch(r), SourceManual)
		if err != nil {
			fail(w, err)
			return
		}
		sendNode(w, 200, n)
	}))
	r.Put("/nodes/{id}/position", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in Position
		if !body(w, r, &in) {
			return
		}
		if err := s.SetPosition(r.Context(), p, chi.URLParam(r, "id"), in.X, in.Y); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(204)
	}))
	r.Post("/nodes/{id}/archive", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		n, err := s.Archive(r.Context(), p, chi.URLParam(r, "id"), ifMatch(r))
		if err != nil {
			fail(w, err)
			return
		}
		sendNode(w, 200, n)
	}))
	r.Post("/nodes/{id}/restore", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		n, err := s.Restore(r.Context(), p, chi.URLParam(r, "id"), ifMatch(r))
		if err != nil {
			fail(w, err)
			return
		}
		sendNode(w, 200, n)
	}))
	r.Delete("/nodes/{id}", needs("node.delete", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.Delete(r.Context(), p, chi.URLParam(r, "id"), r.URL.Query().Get("confirm_name")); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(204)
	}))

	r.Get("/links", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		list, err := s.Links(r.Context(), p, r.URL.Query().Get("hidden") == "true")
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, map[string]any{"items": list})
	}))
	r.Post("/links", needs("link.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct{ A, B, APort, BPort, Speed string }
		var raw struct {
			A     string `json:"a"`
			B     string `json:"b"`
			APort string `json:"a_port"`
			BPort string `json:"b_port"`
			Speed string `json:"speed"`
		}
		_ = in
		if !body(w, r, &raw) {
			return
		}
		l, err := s.CreateLink(r.Context(), p, raw.A, raw.B, raw.APort, raw.BPort, raw.Speed)
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 201, l)
	}))
	r.Patch("/links/{id}", needs("link.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in LinkPatch
		if !body(w, r, &in) {
			return
		}
		l, err := s.UpdateLink(r.Context(), p, chi.URLParam(r, "id"), in)
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, l)
	}))

	r.Delete("/links/{id}", needs("link.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.DeleteLink(r.Context(), p, chi.URLParam(r, "id")); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(204)
	}))

	r.Get("/zones", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		list, err := s.Zones(r.Context())
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, map[string]any{"items": list})
	}))
	r.Post("/zones", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct{ Name, Color, Description string }
		var raw struct {
			Name        string `json:"name"`
			Color       string `json:"color"`
			Description string `json:"description"`
		}
		_ = in
		if !body(w, r, &raw) {
			return
		}
		z, err := s.CreateZone(r.Context(), p, raw.Name, raw.Color, raw.Description)
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 201, z)
	}))
	r.Patch("/zones/{id}", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			Name        *string `json:"name"`
			Color       *string `json:"color"`
			Description *string `json:"description"`
		}
		if !body(w, r, &in) {
			return
		}
		if err := s.UpdateZone(r.Context(), p, chi.URLParam(r, "id"), in.Name, in.Color, in.Description); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(204)
	}))
	r.Delete("/zones/{id}", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.DeleteZone(r.Context(), p, chi.URLParam(r, "id")); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(204)
	}))
	r.Get("/locations", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		list, err := s.Locations(r.Context())
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, map[string]any{"items": list})
	}))
	r.Post("/locations", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			Kind     string  `json:"kind"`
			Name     string  `json:"name"`
			ParentID *string `json:"parent_id"`
		}
		if !body(w, r, &in) {
			return
		}
		l, err := s.CreateLocation(r.Context(), p, in.Kind, in.Name, in.ParentID)
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 201, l)
	}))
	r.Delete("/locations/{id}", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.DeleteLocation(r.Context(), p, chi.URLParam(r, "id")); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(204)
	}))
	r.Get("/subnets", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		list, err := s.Subnets(r.Context())
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, map[string]any{"items": list})
	}))
	r.Post("/subnets", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in SubnetInput
		if !body(w, r, &in) {
			return
		}
		sn, err := s.CreateSubnet(r.Context(), p, in)
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 201, sn)
	}))
	r.Delete("/subnets/{id}", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.DeleteSubnet(r.Context(), p, chi.URLParam(r, "id")); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(204)
	}))
	r.Get("/node-types", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		list, err := s.Types(r.Context())
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, map[string]any{"items": list})
	}))
	r.Post("/node-types", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			ID     string      `json:"id"`
			Label  string      `json:"label"`
			Icon   string      `json:"icon"`
			Fields []TypeField `json:"fields"`
		}
		if !body(w, r, &in) {
			return
		}
		t, err := s.CreateType(r.Context(), p, in.ID, in.Label, in.Icon, in.Fields)
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 201, t)
	}))
	r.Put("/node-types/{id}/fields", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			Fields []TypeField `json:"fields"`
		}
		if !body(w, r, &in) {
			return
		}
		if err := s.UpdateTypeFields(r.Context(), p, chi.URLParam(r, "id"), in.Fields); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(204)
	}))
	r.Delete("/node-types/{id}", needs("node.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.DeleteType(r.Context(), p, chi.URLParam(r, "id")); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(204)
	}))
	r.Get("/views", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		list, err := s.Views(r.Context(), p)
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, map[string]any{"items": list})
	}))
	r.Post("/views", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			Name      string         `json:"name"`
			Filters   map[string]any `json:"filters"`
			IsDefault bool           `json:"is_default"`
		}
		if !body(w, r, &in) {
			return
		}
		v, err := s.CreateView(r.Context(), p, in.Name, in.Filters, in.IsDefault)
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 201, v)
	}))
	r.Post("/views/{id}/default", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.SetDefaultView(r.Context(), p, chi.URLParam(r, "id")); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(204)
	}))
	r.Get("/nodes/{id}/delete-preview", needs("node.delete", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		v, err := s.DeletePreview(r.Context(), p, chi.URLParam(r, "id"))
		if err != nil {
			fail(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, v)
	}))
	r.Delete("/views/{id}", needs("node.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.DeleteView(r.Context(), p, chi.URLParam(r, "id")); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(204)
	}))
}
