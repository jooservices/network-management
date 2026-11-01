package vault

import (
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/identity"
	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

func noStore(w http.ResponseWriter) { w.Header().Set("Cache-Control", "no-store") }

func body(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", "Send valid JSON with only the documented fields.")
		return false
	}
	return true
}

func anyPerm(p *identity.Principal, perm string) bool {
	for _, g := range p.Grants {
		if g.Permissions[perm] {
			return true
		}
	}
	return false
}

func guard(perm string, h func(http.ResponseWriter, *http.Request, *identity.Principal)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p := identity.PrincipalFrom(r.Context())
		if p == nil || !anyPerm(p, perm) {
			apierr.Write(w, apierr.Forbidden)
			return
		}
		h(w, r, p)
	}
}

// Routes mounts the vault endpoints. Mount inside a group that already requires a signed-in person.
func (s *Service) Routes(r chi.Router) {
	r.Get("/nodes/{id}/credentials", guard("credential.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		list, err := s.ForNode(r.Context(), p, chi.URLParam(r, "id"))
		if err != nil {
			apierr.Write(w, err)
			return
		}
		noStore(w)
		nhttp.WriteJSON(w, 200, map[string]any{"items": list})
	}))
	r.Post("/nodes/{id}/credentials", guard("credential.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in Input
		if !body(w, r, &in) {
			return
		}
		c, err := s.Create(r.Context(), p, chi.URLParam(r, "id"), in)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		noStore(w)
		nhttp.WriteJSON(w, 201, c)
	}))
	r.Patch("/credentials/{id}", guard("credential.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			Label    *string `json:"label"`
			Username *string `json:"username"`
		}
		if !body(w, r, &in) {
			return
		}
		c, err := s.Update(r.Context(), p, chi.URLParam(r, "id"), in.Label, in.Username)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, c)
	}))
	r.Post("/credentials/{id}/rotate", guard("credential.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in Input
		if !body(w, r, &in) {
			return
		}
		c, err := s.Rotate(r.Context(), p, chi.URLParam(r, "id"), in.Secret, "")
		if err != nil {
			apierr.Write(w, err)
			return
		}
		noStore(w)
		nhttp.WriteJSON(w, 200, c)
	}))
	r.Get("/credentials/{id}/versions", guard("credential.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		list, err := s.Versions(r.Context(), p, chi.URLParam(r, "id"))
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, map[string]any{"items": list})
	}))
	r.Post("/credentials/{id}/restore", guard("credential.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			Version int `json:"version"`
		}
		if !body(w, r, &in) {
			return
		}
		c, err := s.Restore(r.Context(), p, chi.URLParam(r, "id"), in.Version)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, c)
	}))
	r.Delete("/credentials/{id}", guard("credential.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.Delete(r.Context(), p, chi.URLParam(r, "id")); err != nil {
			apierr.Write(w, err)
			return
		}
		w.WriteHeader(204)
	}))
	r.Post("/credentials/{id}/reveal", guard("credential.reveal", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			Reason   string `json:"reason"`
			TOTPCode string `json:"totp_code"`
		}
		if !body(w, r, &in) {
			return
		}
		sec, err := s.Reveal(r.Context(), p, chi.URLParam(r, "id"), in.Reason, in.TOTPCode)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		noStore(w)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"secret": sec.Reveal(), "hide_after_seconds": 15})
	}))

	r.Get("/vault/status", guard("credential.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		st, err := s.Status(r.Context(), p)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, st)
	}))
	r.Post("/vault/unlock", guard("credential.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			TOTPCode string `json:"totp_code"`
		}
		if !body(w, r, &in) {
			return
		}
		until, err := s.ident.UnlockVault(r.Context(), p, in.TOTPCode)
		if err != nil {
			apierr.Write(w, apierr.Field("totp_code", "totp_invalid", "That code is not valid, or it was already used. Wait for the next one."))
			return
		}
		nhttp.WriteJSON(w, 200, map[string]any{"unlocked": true, "unlocked_until": until})
	}))
	r.Post("/vault/lock", guard("credential.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.ident.LockVault(r.Context(), p); err != nil {
			apierr.Write(w, err)
			return
		}
		w.WriteHeader(204)
	}))
	r.Get("/vault/credentials", guard("credential.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		list, err := s.All(r.Context(), p)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		noStore(w)
		nhttp.WriteJSON(w, 200, map[string]any{"items": list})
	}))
	r.Get("/vault/profiles", guard("credential.read", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		list, err := s.Profiles(r.Context(), p)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, map[string]any{"items": list})
	}))
	r.Post("/vault/profiles", guard("credential.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in ProfileInput
		if !body(w, r, &in) {
			return
		}
		pr, err := s.CreateProfile(r.Context(), p, in)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 201, pr)
	}))
	r.Patch("/vault/profiles/{id}", guard("credential.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in ProfilePatch
		if !body(w, r, &in) {
			return
		}
		pr, err := s.UpdateProfile(r.Context(), p, chi.URLParam(r, "id"), in)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, pr)
	}))
	r.Post("/credential-profiles/{id}/test", guard("credential.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			Address string `json:"address"`
		}
		if !body(w, r, &in) {
			return
		}
		out, err := s.TestProfile(r.Context(), p, chi.URLParam(r, "id"), in.Address)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		nhttp.WriteJSON(w, 200, out)
	}))
	r.Get("/me/reveal-reasons", guard("credential.reveal", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		list, err := s.RevealReasons(r.Context(), p)
		if err != nil {
			apierr.Write(w, err)
			return
		}
		noStore(w)
		nhttp.WriteJSON(w, 200, map[string]any{"items": list})
	}))
	r.Post("/vault/profiles/reorder", guard("credential.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		var in struct {
			IDs []string `json:"ids"`
		}
		if !body(w, r, &in) {
			return
		}
		if err := s.ReorderProfiles(r.Context(), p, in.IDs); err != nil {
			apierr.Write(w, err)
			return
		}
		w.WriteHeader(204)
	}))
	r.Delete("/vault/profiles/{id}", guard("credential.write", func(w http.ResponseWriter, r *http.Request, p *identity.Principal) {
		if err := s.DeleteProfile(r.Context(), p, chi.URLParam(r, "id")); err != nil {
			apierr.Write(w, err)
			return
		}
		w.WriteHeader(204)
	}))
}
