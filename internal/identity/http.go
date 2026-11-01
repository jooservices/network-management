package identity

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/jooservices/network-management/internal/platform/apierr"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

// Cookie names.
const (
	SessionCookie = "nm_session"
	CSRFCookie    = "nm_csrf"
)

type ctxKey int

const principalKey ctxKey = 1

// PrincipalFrom returns the signed-in person stored by Authenticate (nil when none).
func PrincipalFrom(ctx context.Context) *Principal {
	p, _ := ctx.Value(principalKey).(*Principal)
	return p
}

func clientIP(r *http.Request) string {
	h, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return h
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", "Send valid JSON with only the documented fields.")
		return false
	}
	return true
}

func (s *Service) secure(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

func (s *Service) setCookies(w http.ResponseWriter, r *http.Request, t SessionTokens) {
	secure := s.secure(r)
	http.SetCookie(w, &http.Cookie{Name: SessionCookie, Value: t.ID, Path: "/", Expires: t.Expires, HttpOnly: true, Secure: secure, SameSite: http.SameSiteLaxMode})
	http.SetCookie(w, &http.Cookie{Name: CSRFCookie, Value: t.CSRF, Path: "/", Expires: t.Expires, HttpOnly: false, Secure: secure, SameSite: http.SameSiteLaxMode})
}

func (s *Service) clearCookies(w http.ResponseWriter) {
	for _, n := range []string{SessionCookie, CSRFCookie} {
		http.SetCookie(w, &http.Cookie{Name: n, Value: "", Path: "/", MaxAge: -1})
	}
}

func problemFor(w http.ResponseWriter, err error) {
	var ve *ValidationError
	var rl *RateLimitedError
	switch {
	case errors.As(err, &ve):
		fe := make([]nhttp.FieldError, len(ve.Errors))
		for i, e := range ve.Errors {
			fe[i] = nhttp.FieldError{Field: e.Field, Code: e.Code, Message: e.Msg}
		}
		nhttp.WriteValidation(w, fe)
	case errors.As(err, &rl):
		w.Header().Set("Retry-After", strconv.Itoa(int(rl.RetryAfter.Seconds())))
		nhttp.WriteProblem(w, http.StatusTooManyRequests, "rate_limited", "Too many attempts", "Wait a moment and try again.")
	case errors.Is(err, ErrInvalidCredentials):
		nhttp.WriteProblem(w, http.StatusUnauthorized, "invalid_credentials", "Sign-in failed", "Email, password or code is incorrect, or too many attempts. Try again later.")
	case errors.Is(err, ErrSetupCompleted):
		nhttp.WriteProblem(w, http.StatusConflict, "setup_completed", "Setup is already done", "This installation already has an Owner. Sign in instead.")
	case errors.Is(err, ErrSetupTokenInvalid):
		nhttp.WriteProblem(w, http.StatusUnauthorized, "setup_token_invalid", "The setup token is not valid", "Use the token from the server log, or run `netmgmt setup token` for a new one.")
	case errors.Is(err, ErrSetupPendingExpired):
		nhttp.WriteProblem(w, http.StatusGone, "setup_pending_expired", "The setup request expired", "Start the setup again.")
	case errors.Is(err, ErrTOTPInvalid):
		nhttp.WriteProblem(w, http.StatusUnprocessableEntity, "totp_invalid", "The code is not valid", "Enter the 6 digits shown in your authenticator app.")
	case errors.Is(err, ErrNotFound):
		nhttp.WriteProblem(w, http.StatusNotFound, "not_found", "Not found", "No such resource.")
	default:
		nhttp.WriteProblem(w, http.StatusInternalServerError, "internal_error", "Something went wrong", "The server hit an unexpected error. Try again; if it keeps happening, give the request id to the administrator.")
	}
}

// sameSite refuses cross-site browser requests by their Fetch Metadata header.
func sameSite(r *http.Request) bool {
	v := r.Header.Get("Sec-Fetch-Site")
	return v == "" || v == "same-origin" || v == "none"
}

// Protect is middleware: it needs a valid session, and for POST/PUT/PATCH/DELETE a matching CSRF token.
func (s *Service) Protect(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if v := bearer(r); v != "" { // an API token: no cookies, so no CSRF check
			p, err := s.authenticateToken(r.Context(), r, v)
			if err != nil {
				code := "token_invalid"
				switch {
				case errors.Is(err, ErrTokenExpired):
					code = "token_expired"
				case errors.Is(err, ErrTokenRevoked):
					code = "token_revoked"
				case !errors.Is(err, ErrTokenInvalid):
					nhttp.WriteProblem(w, http.StatusInternalServerError, "internal_error", "Something went wrong", "The server hit an unexpected error. Try again; if it keeps happening, give the request id to the administrator.")
					return
				}
				nhttp.WriteProblem(w, http.StatusUnauthorized, code, "The API token is not valid", "Create a new token, or ask an Owner.")
				return
			}
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), principalKey, p)))
			return
		}
		p, err := s.Authenticate(r.Context(), r)
		if err != nil {
			code, title := "unauthenticated", "Sign in to continue"
			if errors.Is(err, ErrSessionRevoked) {
				code, title = "session_revoked", "Your session ended. Sign in again."
			}
			nhttp.WriteProblem(w, http.StatusUnauthorized, code, title, "")
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
			c, _ := r.Cookie(CSRFCookie)
			cv := ""
			if c != nil {
				cv = c.Value
			}
			if !sameSite(r) || !p.CSRFValid(r.Header.Get("X-CSRF-Token"), cv) {
				nhttp.WriteProblem(w, http.StatusForbidden, "csrf_failed", "The request was refused", "Reload the page and try again.")
				return
			}
		}
		if p.EnrolmentRequired() {
			path := r.URL.Path
			if !strings.HasSuffix(path, "/me") && !strings.HasSuffix(path, "/auth/logout") && !strings.Contains(path, "/me/totp/") {
				nhttp.WriteProblem(w, http.StatusForbidden, "totp_enrolment_required", "Set up two-factor sign-in first", "Open your account and turn on the authenticator app.")
				return
			}
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), principalKey, p)))
	})
}

// Require wraps a handler so that only people holding the permission reach it (403 otherwise).
func Require(perm string, h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p := PrincipalFrom(r.Context())
		if p == nil || !p.Can(perm) {
			nhttp.WriteProblem(w, http.StatusForbidden, "forbidden", "You do not have access", "Your role does not allow this. Ask an Owner.")
			return
		}
		h(w, r)
	}
}

// Routes mounts the public and protected identity endpoints under /api/v1.
func (s *Service) Routes(r chi.Router) {
	r.Get("/setup/status", func(w http.ResponseWriter, r *http.Request) {
		req, err := s.SetupRequired(r.Context())
		if err != nil {
			problemFor(w, err)
			return
		}
		nhttp.WriteJSON(w, http.StatusOK, map[string]bool{"setup_required": req})
	})
	r.Post("/setup/begin", func(w http.ResponseWriter, r *http.Request) {
		if !sameSite(r) {
			nhttp.WriteProblem(w, http.StatusForbidden, "csrf_failed", "The request was refused", "")
			return
		}
		var b struct {
			SetupToken  string `json:"setup_token"`
			OrgName     string `json:"org_name"`
			DisplayName string `json:"owner_display_name"`
			Email       string `json:"email"`
			Password    string `json:"password"`
		}
		if !decode(w, r, &b) {
			return
		}
		res, err := s.Begin(r.Context(), SetupBegin{SetupToken: b.SetupToken, OrgName: b.OrgName, DisplayName: b.DisplayName, Email: b.Email, Password: b.Password})
		if err != nil {
			problemFor(w, err)
			return
		}
		nhttp.WriteJSON(w, http.StatusCreated, res)
	})
	r.Post("/setup/complete", func(w http.ResponseWriter, r *http.Request) {
		if !sameSite(r) {
			nhttp.WriteProblem(w, http.StatusForbidden, "csrf_failed", "The request was refused", "")
			return
		}
		var b struct {
			SetupID  string `json:"setup_id"`
			TOTPCode string `json:"totp_code"`
		}
		if !decode(w, r, &b) {
			return
		}
		res, err := s.Complete(r.Context(), b.SetupID, b.TOTPCode, clientIP(r), r.UserAgent())
		if err != nil {
			problemFor(w, err)
			return
		}
		s.setCookies(w, r, res.Session)
		w.Header().Set("Cache-Control", "no-store")
		nhttp.WriteJSON(w, http.StatusCreated, map[string]any{"recovery_codes": res.RecoveryCodes, "user": res.User})
	})
	r.Post("/auth/login", func(w http.ResponseWriter, r *http.Request) {
		if !sameSite(r) {
			nhttp.WriteProblem(w, http.StatusForbidden, "csrf_failed", "The request was refused", "")
			return
		}
		var b struct{ Email, Password string }
		if !decode(w, r, &b) {
			return
		}
		res, err := s.Login(r.Context(), b.Email, b.Password, clientIP(r), r.UserAgent())
		if err != nil {
			problemFor(w, err)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		if res.TOTPRequired {
			nhttp.WriteJSON(w, http.StatusOK, map[string]any{"totp_required": true, "login_challenge": res.Challenge})
			return
		}
		s.setCookies(w, r, *res.Session)
		nhttp.WriteJSON(w, http.StatusOK, map[string]any{"totp_required": false})
	})
	r.Post("/auth/login/totp", func(w http.ResponseWriter, r *http.Request) {
		if !sameSite(r) {
			nhttp.WriteProblem(w, http.StatusForbidden, "csrf_failed", "The request was refused", "")
			return
		}
		var b struct {
			Challenge string `json:"login_challenge"`
			TOTPCode  string `json:"totp_code"`
			Recovery  string `json:"recovery_code"`
		}
		if !decode(w, r, &b) {
			return
		}
		sess, err := s.LoginTOTP(r.Context(), b.Challenge, b.TOTPCode, b.Recovery, clientIP(r), r.UserAgent())
		if err != nil {
			problemFor(w, err)
			return
		}
		s.setCookies(w, r, *sess)
		w.Header().Set("Cache-Control", "no-store")
		nhttp.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
	})
	r.Group(func(r chi.Router) {
		r.Use(s.Protect)
		r.Post("/auth/logout", func(w http.ResponseWriter, r *http.Request) {
			if err := s.Logout(r.Context(), PrincipalFrom(r.Context())); err != nil {
				problemFor(w, err)
				return
			}
			s.clearCookies(w)
			w.WriteHeader(http.StatusNoContent)
		})
		r.Get("/auth/sessions", func(w http.ResponseWriter, r *http.Request) {
			list, err := s.Sessions(r.Context(), PrincipalFrom(r.Context()))
			if err != nil {
				problemFor(w, err)
				return
			}
			nhttp.WriteJSON(w, http.StatusOK, map[string]any{"items": list})
		})
		r.Delete("/auth/sessions/{id}", func(w http.ResponseWriter, r *http.Request) {
			if err := s.RevokeSession(r.Context(), PrincipalFrom(r.Context()), chi.URLParam(r, "id")); err != nil {
				problemFor(w, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		})
		s.tokenRoutes(r)
		r.Get("/me", func(w http.ResponseWriter, r *http.Request) {
			p := PrincipalFrom(r.Context())
			role, scope := p.RoleAndScope()
			nhttp.WriteJSON(w, http.StatusOK, map[string]any{"id": p.UserID, "email": p.Email, "display_name": p.Name, "state": p.State, "totp_enabled": p.TOTPEnabled,
				"totp_enrolment_required": p.EnrolmentRequired(), "role": role, "scope": scope, "permissions": p.Permissions(),
				"preferences": s.preferences(r.Context(), p.UserID), "organisation_time_zone": s.orgTimeZone(r.Context())})
		})
		r.Patch("/me/preferences", func(w http.ResponseWriter, r *http.Request) {
			var in map[string]any
			r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
			dec := json.NewDecoder(r.Body)
			if err := dec.Decode(&in); err != nil {
				nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", "Send an object with theme, time_zone and/or ui.")
				return
			}
			prefs, err := s.SetPreferences(r.Context(), PrincipalFrom(r.Context()), in)
			if err != nil {
				apierr.Write(w, err)
				return
			}
			nhttp.WriteJSON(w, http.StatusOK, prefs)
		})
		r.Post("/me/password", func(w http.ResponseWriter, r *http.Request) {
			var b struct {
				Current string `json:"current_password"`
				New     string `json:"new_password"`
			}
			if !decode(w, r, &b) {
				return
			}
			if err := s.ChangePassword(r.Context(), PrincipalFrom(r.Context()), b.Current, b.New); err != nil {
				problemFor(w, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		})
		r.Post("/me/totp/begin", func(w http.ResponseWriter, r *http.Request) {
			secret, uri, err := s.BeginTOTP(r.Context(), PrincipalFrom(r.Context()))
			if err != nil {
				problemFor(w, err)
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			nhttp.WriteJSON(w, http.StatusOK, map[string]string{"totp_secret": secret, "otpauth_uri": uri})
		})
		r.Post("/me/totp/enable", func(w http.ResponseWriter, r *http.Request) {
			var b struct {
				Code string `json:"totp_code"`
			}
			if !decode(w, r, &b) {
				return
			}
			codes, err := s.EnableTOTP(r.Context(), PrincipalFrom(r.Context()), b.Code)
			if err != nil {
				problemFor(w, err)
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			nhttp.WriteJSON(w, http.StatusOK, map[string]any{"recovery_codes": codes})
		})
		r.Post("/me/recovery-codes", func(w http.ResponseWriter, r *http.Request) {
			var b struct {
				Code string `json:"totp_code"`
			}
			if !decode(w, r, &b) {
				return
			}
			codes, err := s.RegenerateRecoveryCodes(r.Context(), PrincipalFrom(r.Context()), b.Code)
			if err != nil {
				problemFor(w, err)
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			nhttp.WriteJSON(w, http.StatusOK, map[string]any{"recovery_codes": codes})
		})
		r.Get("/roles", Require("users.read", func(w http.ResponseWriter, r *http.Request) {
			rows, err := s.pool.Query(r.Context(), `SELECT name, description, permissions, requires_totp FROM roles ORDER BY CASE name WHEN 'Owner' THEN 0 WHEN 'Operator' THEN 1 WHEN 'Viewer' THEN 2 ELSE 3 END, name`)
			if err != nil {
				problemFor(w, err)
				return
			}
			defer rows.Close()
			type role struct {
				Name         string   `json:"name"`
				Description  string   `json:"description"`
				Permissions  []string `json:"permissions"`
				RequiresTOTP bool     `json:"requires_totp"`
			}
			out := []role{}
			for rows.Next() {
				var x role
				if err := rows.Scan(&x.Name, &x.Description, &x.Permissions, &x.RequiresTOTP); err != nil {
					problemFor(w, err)
					return
				}
				out = append(out, x)
			}
			nhttp.WriteJSON(w, http.StatusOK, map[string]any{"items": out})
		}))
		r.Get("/users", Require("users.read", func(w http.ResponseWriter, r *http.Request) {
			list, err := s.ListUsers(r.Context())
			if err != nil {
				problemFor(w, err)
				return
			}
			nhttp.WriteJSON(w, http.StatusOK, map[string]any{"items": list})
		}))
		r.Post("/users", Require("users.write", func(w http.ResponseWriter, r *http.Request) {
			var b struct {
				Email       string `json:"email"`
				DisplayName string `json:"display_name"`
				Role        string `json:"role"`
				Scope       string `json:"scope"`
			}
			if !decode(w, r, &b) {
				return
			}
			st, sv, ok := parseScope(b.Scope)
			if !ok {
				problemFor(w, &ValidationError{Errors: []FieldError{{"scope", "field_invalid", "Scope must be all or zone:<name>."}}})
				return
			}
			u, tok, err := s.InviteUser(r.Context(), PrincipalFrom(r.Context()), Invite{Email: b.Email, DisplayName: b.DisplayName, Role: b.Role, ScopeType: st, ScopeValue: sv})
			if err != nil {
				problemFor(w, err)
				return
			}
			nhttp.WriteJSON(w, http.StatusCreated, map[string]any{"user": u, "invite_token": tok, "invite_valid_days": 7})
		}))
		r.Patch("/users/{id}", Require("users.write", func(w http.ResponseWriter, r *http.Request) {
			var b struct {
				Role  string `json:"role"`
				Scope string `json:"scope"`
				State string `json:"state"`
			}
			if !decode(w, r, &b) {
				return
			}
			if err := s.UpdateUser(r.Context(), PrincipalFrom(r.Context()), chi.URLParam(r, "id"), b.Role, b.Scope, b.State); err != nil {
				problemFor(w, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		}))
		r.Post("/users/{id}/reset-totp", Require("users.write", func(w http.ResponseWriter, r *http.Request) {
			if err := s.ResetTOTP(r.Context(), PrincipalFrom(r.Context()), chi.URLParam(r, "id")); err != nil {
				problemFor(w, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		}))
	})
	r.Post("/auth/accept-invite", func(w http.ResponseWriter, r *http.Request) {
		if !sameSite(r) {
			nhttp.WriteProblem(w, http.StatusForbidden, "csrf_failed", "The request was refused", "")
			return
		}
		var b struct {
			Token    string `json:"invite_token"`
			Password string `json:"password"`
		}
		if !decode(w, r, &b) {
			return
		}
		if err := s.AcceptInvite(r.Context(), b.Token, b.Password); err != nil {
			problemFor(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

var _ = time.Second
