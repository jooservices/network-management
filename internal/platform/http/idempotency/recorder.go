package idempotency

import (
	"bytes"
	"encoding/json"
	"net/http"

	"github.com/jooservices/network-management/internal/platform/crypto"
)

// skipped response headers are not kept: they describe the connection or this one response, not the content.
var skipped = map[string]bool{
	"Content-Length": true, "Date": true, "Connection": true, "Keep-Alive": true, "Transfer-Encoding": true,
	"X-Request-Id": true, // the replay has its own request id
}

// recorder passes the response through to the client and keeps a copy of its status, headers and body.
type recorder struct {
	http.ResponseWriter
	status   int
	wrote    bool
	body     bytes.Buffer
	limit    int
	overflow bool
}

// Unwrap lets http.ResponseController reach the real writer (Flush, Hijack).
func (r *recorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

func (r *recorder) WriteHeader(code int) {
	if !r.wrote {
		r.status, r.wrote = code, true
	}
	r.ResponseWriter.WriteHeader(code)
}

func (r *recorder) Write(b []byte) (int, error) {
	r.wrote = true
	if !r.overflow {
		if r.body.Len()+len(b) > r.limit {
			r.overflow = true
			r.body.Reset()
		} else {
			r.body.Write(b)
		}
	}
	return r.ResponseWriter.Write(b)
}

func (r *recorder) keptHeaders() map[string][]string {
	kept := map[string][]string{}
	for k, v := range r.Header() {
		if !skipped[http.CanonicalHeaderKey(k)] {
			kept[k] = append([]string(nil), v...)
		}
	}
	return kept
}

// stored is the response as it is sealed into the table.
type stored struct {
	Status int                 `json:"status"`
	Header map[string][]string `json:"header"`
	Body   []byte              `json:"body"`
}

func seal(kek *crypto.KEK, req request, s stored) ([]byte, error) {
	plain, err := json.Marshal(s)
	if err != nil {
		return nil, err
	}
	env, err := crypto.Seal(kek, plain, req.aad())
	if err != nil {
		return nil, err
	}
	return env.Marshal()
}

func open(kek *crypto.KEK, req request, sealed []byte) (stored, error) {
	var s stored
	env, err := crypto.ParseEnvelope(sealed)
	if err != nil {
		return s, err
	}
	plain, err := crypto.Open(kek, env, req.aad())
	if err != nil {
		return s, err
	}
	return s, json.Unmarshal(plain, &s)
}
