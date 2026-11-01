// Package auditapi serves the audit log over HTTP: the filtered list, CSV export, the hash-chain check and the history of one node.
package auditapi

import (
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/audit"
	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

// API serves the audit endpoints.
type API struct{ pool *pgxpool.Pool }

// New returns the API.
func New(pool *pgxpool.Pool) *API { return &API{pool: pool} }

func filter(r *http.Request) (audit.Filter, error) {
	q := r.URL.Query()
	f := audit.Filter{Actor: q.Get("actor"), ActionLike: q.Get("action"), TargetType: q.Get("target_type"), TargetID: q.Get("target_id"), Text: q.Get("q")}
	f.Limit, _ = strconv.Atoi(q.Get("limit"))
	f.Cursor, _ = strconv.ParseInt(q.Get("cursor"), 10, 64)
	for key, dst := range map[string]*time.Time{"from": &f.From, "to": &f.To} {
		if v := q.Get(key); v != "" {
			t, err := time.Parse(time.RFC3339, v)
			if err != nil {
				return f, apierr.Field(key, "invalid", "Use an RFC 3339 time such as 2026-11-01T09:00:00Z.")
			}
			*dst = t
		}
	}
	return f, nil
}

// Routes mounts the endpoints inside a group that already requires a signed-in person.
//
//	GET /audit, /audit/export.csv   audit.read (whole network)
//	GET /audit/verify               settings.write (Owner)
//	GET /nodes/{id}/history         audit.read in the node's zone, and node.read
func (a *API) Routes(r chi.Router) {
	r.Get("/audit", identity.Require("audit.read", func(w http.ResponseWriter, r *http.Request) {
		f, err := filter(r)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		list, next, err := audit.List(r.Context(), a.pool, f)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		if list == nil {
			list = []audit.Entry{}
		}
		cursor := ""
		if next > 0 {
			cursor = strconv.FormatInt(next, 10)
		}
		nhttp.WriteJSON(w, http.StatusOK, map[string]any{"items": list, "next_cursor": cursor})
	}))
	r.Get("/audit/export.csv", identity.Require("audit.read", func(w http.ResponseWriter, r *http.Request) {
		f, err := filter(r)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="audit-log.csv"`)
		if err := audit.WriteCSV(r.Context(), a.pool, f, w); err != nil {
			return // the header is already sent; the client sees a short file
		}
	}))
	r.Get("/audit/verify", identity.Require("settings.write", func(w http.ResponseWriter, r *http.Request) {
		bad, err := audit.Verify(r.Context(), a.pool)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, http.StatusOK, map[string]any{"intact": bad == 0, "first_bad_id": bad})
	}))
	r.Get("/nodes/{id}/history", func(w http.ResponseWriter, r *http.Request) {
		p := identity.PrincipalFrom(r.Context())
		id := chi.URLParam(r, "id")
		uid, err := uuid.Parse(id)
		if p == nil || err != nil {
			apierr.Write(w, apierr.NotFound)
			return
		}
		var zone string
		if err := a.pool.QueryRow(r.Context(), `SELECT z.name FROM nodes n JOIN zones z ON z.id=n.zone_id WHERE n.id=$1`, uid).Scan(&zone); err != nil || !p.CanIn("node.read", zone) {
			apierr.Write(w, apierr.NotFound)
			return
		}
		if !p.CanIn("audit.read", zone) {
			apierr.Write(w, apierr.Forbidden)
			return
		}
		f, err := filter(r)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		f.TargetType, f.TargetID, f.Actor, f.ActionLike = "node", id, "", ""
		list, next, err := audit.List(r.Context(), a.pool, f)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		if list == nil {
			list = []audit.Entry{}
		}
		cursor := ""
		if next > 0 {
			cursor = strconv.FormatInt(next, 10)
		}
		nhttp.WriteJSON(w, http.StatusOK, map[string]any{"items": list, "next_cursor": cursor})
	})
}
