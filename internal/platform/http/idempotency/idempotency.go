// Package idempotency makes a retried POST safe. A request that carries an Idempotency-Key header is answered once: the first
// response is kept for 24 hours (sealed with the vault key, because an answer may hold a secret) and a repeat with the same body
// gets that response back with the header Idempotent-Replayed: true, without running the handler again (JOONETM-582).
package idempotency

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jooservices/network-management/internal/platform/crypto"
	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

const (
	// Header is the request header that turns idempotency on for one POST.
	Header = "Idempotency-Key"
	// ReplayedHeader is set on a response that was stored by an earlier request.
	ReplayedHeader = "Idempotent-Replayed"
	// TTL is how long a stored response is kept.
	TTL = 24 * time.Hour

	maxKeyLength = 255
	// beginAttempts bounds the loop that retries when a row disappears between the insert and the read.
	beginAttempts = 3
)

// Options configures Middleware.
type Options struct {
	Pool *pgxpool.Pool
	// KEK seals the stored responses.
	KEK *crypto.KEK
	// Actor names the asker of a request; two askers never share a name (see ActorFromCredentials).
	Actor func(r *http.Request) string
	// Now defaults to time.Now.
	Now func() time.Time
	// InProgressTimeout is how long a request that never finished (a crash) blocks its key. Default 2 minutes.
	InProgressTimeout time.Duration
	// MaxRequestBody is the largest request body accepted together with a key. Default 8 MiB.
	MaxRequestBody int64
	// MaxResponseBody is the largest response that is stored; a larger one is sent but not stored. Default 1 MiB.
	MaxResponseBody int
	// Log receives the cause of an internal error, which is never sent to the client. It may be nil.
	Log *slog.Logger
}

// New returns the middleware. Only POST requests that carry the header are affected; every other request passes through.
func New(o Options) (func(http.Handler) http.Handler, error) {
	if o.Pool == nil || o.KEK == nil || o.Actor == nil {
		return nil, errors.New("idempotency: a pool, a key and an actor resolver are required")
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.InProgressTimeout <= 0 {
		o.InProgressTimeout = 2 * time.Minute
	}
	if o.MaxRequestBody <= 0 {
		o.MaxRequestBody = 8 << 20
	}
	if o.MaxResponseBody <= 0 {
		o.MaxResponseBody = 1 << 20
	}
	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}
	m := &middleware{o: o, store: store{pool: o.Pool}}
	return m.wrap, nil
}

type middleware struct {
	o     Options
	store store
}

func (m *middleware) wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		values := r.Header.Values(Header)
		if r.Method != http.MethodPost || len(values) == 0 {
			next.ServeHTTP(w, r)
			return
		}
		key, ok := validKey(values)
		if !ok {
			nhttp.WriteProblem(w, http.StatusBadRequest, "invalid_idempotency_key", "The idempotency key is not valid",
				"Send one Idempotency-Key of 1 to 255 visible ASCII characters.")
			return
		}
		body, ok := m.readBody(w, r)
		if !ok {
			return
		}
		m.serve(w, r, next, key, body)
	})
}

// validKey accepts exactly one value of 1..255 visible ASCII characters (no space).
func validKey(values []string) (string, bool) {
	if len(values) != 1 || values[0] == "" || len(values[0]) > maxKeyLength {
		return "", false
	}
	for i := 0; i < len(values[0]); i++ {
		if c := values[0][i]; c < 0x21 || c > 0x7e {
			return "", false
		}
	}
	return values[0], true
}

func (m *middleware) readBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	b, err := io.ReadAll(io.LimitReader(r.Body, m.o.MaxRequestBody+1))
	if err != nil {
		nhttp.WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", "Send the complete request body.")
		return nil, false
	}
	if int64(len(b)) > m.o.MaxRequestBody {
		nhttp.WriteProblem(w, http.StatusRequestEntityTooLarge, "request_too_large", "The request is too large",
			"A request with an Idempotency-Key may not be larger than the limit of the service.")
		return nil, false
	}
	r.Body = io.NopCloser(bytes.NewReader(b))
	return b, true
}

func (m *middleware) serve(w http.ResponseWriter, r *http.Request, next http.Handler, key string, body []byte) {
	sum := sha256.Sum256(body)
	now := m.o.Now()
	req := request{actor: m.o.Actor(r), key: key, method: r.Method, path: r.URL.Path, hash: sum[:], now: now, expires: now.Add(TTL), lease: now.Add(-m.o.InProgressTimeout)}

	for attempt := 0; attempt < beginAttempts; attempt++ {
		held, err := m.store.begin(r.Context(), req)
		if err != nil {
			m.internalError(w, r, err)
			return
		}
		if held == nil { // this request owns the key and runs the handler
			m.run(w, r, next, req)
			return
		}
		switch {
		case !held.matches(req):
			nhttp.WriteProblem(w, http.StatusUnprocessableEntity, "idempotency_key_reused", "The idempotency key was used for another request",
				"Use a new Idempotency-Key for a request with a different method, path or body.")
		case held.state == stateInProgress:
			nhttp.WriteProblem(w, http.StatusConflict, "idempotency_in_progress", "The first request with this key is still running",
				"Wait for it to finish, then repeat the request to get its response.")
		default:
			m.replay(w, r, held, req)
		}
		return
	}
	m.internalError(w, r, errors.New("the key kept changing state"))
}

// run executes the handler and keeps its response. A 5xx answer, a panic and a response too large to keep release the key so the
// client may retry.
func (m *middleware) run(w http.ResponseWriter, r *http.Request, next http.Handler, req request) {
	rec := &recorder{ResponseWriter: w, status: http.StatusOK, limit: m.o.MaxResponseBody}
	kept := false
	defer func() {
		ctx := context.WithoutCancel(r.Context()) // the client may have gone away; the row must still be settled
		if kept {
			return
		}
		_ = m.store.release(ctx, req)
	}()
	next.ServeHTTP(rec, r)
	if rec.status >= http.StatusInternalServerError || rec.overflow {
		return
	}
	sealed, err := seal(m.o.KEK, req, stored{Status: rec.status, Header: rec.keptHeaders(), Body: rec.body.Bytes()})
	if err != nil {
		return
	}
	if err := m.store.complete(context.WithoutCancel(r.Context()), req, rec.status, sealed); err == nil {
		kept = true
	}
}

func (m *middleware) replay(w http.ResponseWriter, r *http.Request, held *row, req request) {
	s, err := open(m.o.KEK, req, held.response)
	if err != nil {
		m.internalError(w, r, err)
		return
	}
	for k, vs := range s.Header {
		for _, v := range vs {
			w.Header().Add(k, v)
		}
	}
	w.Header().Set(ReplayedHeader, "true")
	w.WriteHeader(s.Status)
	_, _ = w.Write(s.Body)
}

func (m *middleware) internalError(w http.ResponseWriter, r *http.Request, err error) {
	id := nhttp.RequestIDFrom(r.Context())
	m.o.Log.Error("idempotency failed", "error", err.Error(), "request_id", id)
	nhttp.WriteProblem(w, http.StatusInternalServerError, "internal_error", "Something went wrong",
		"The server hit an unexpected error. Try again; if it keeps happening, give the request id "+id+" to the administrator.")
}

// request is one idempotent POST as the store sees it.
type request struct {
	actor   string
	key     string
	method  string
	path    string
	hash    []byte
	now     time.Time
	expires time.Time
	lease   time.Time // an in-progress row created before this is abandoned
}

// aad binds a sealed response to its actor and key, so a copied row cannot be opened under another one.
func (r request) aad() []byte { return []byte(r.actor + "\x00" + r.key) }

// ActorFromCredentials returns an Options.Actor resolver that never collides between two askers: the hash of the session cookie, else
// the hash of the bearer token, else the client address (an anonymous public POST). The credential itself is never stored.
func ActorFromCredentials(sessionCookie string) func(*http.Request) string {
	return func(r *http.Request) string {
		if v, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok && v != "" {
			return "token:" + digest(v)
		}
		if c, err := r.Cookie(sessionCookie); err == nil && c.Value != "" {
			return "session:" + digest(c.Value)
		}
		return "ip:" + clientIP(r)
	}
}

func digest(v string) string {
	h := sha256.Sum256([]byte(v))
	return hex.EncodeToString(h[:16])
}

func clientIP(r *http.Request) string {
	if i := strings.LastIndex(r.RemoteAddr, ":"); i > 0 {
		return strings.Trim(r.RemoteAddr[:i], "[]")
	}
	return r.RemoteAddr
}
