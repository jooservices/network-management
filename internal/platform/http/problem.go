// Package http holds the HTTP building blocks every module uses: problem details, middleware, health and the server.
package http

import (
	"encoding/json"
	"net/http"
)

// Problem is an RFC 9457 problem-details body. Code is a stable machine-readable name such as "validation_failed".
type Problem struct {
	Type   string       `json:"type"`
	Title  string       `json:"title"`
	Status int          `json:"status"`
	Detail string       `json:"detail,omitempty"`
	Code   string       `json:"code"`
	Errors []FieldError `json:"errors,omitempty"`
}

// FieldError names one invalid input field of a request.
type FieldError struct {
	Field   string `json:"field"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

// WriteProblem sends a problem-details response.
func WriteProblem(w http.ResponseWriter, status int, code, title, detail string) {
	p := Problem{Type: "about:blank", Title: title, Status: status, Detail: detail, Code: code}
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(p)
}

// WriteValidation sends a 422 problem listing every invalid field.
func WriteValidation(w http.ResponseWriter, errs []FieldError) {
	code := "validation_failed"
	if len(errs) == 1 {
		code = errs[0].Code
	}
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusUnprocessableEntity)
	_ = json.NewEncoder(w).Encode(Problem{Type: "about:blank", Title: "The request has invalid fields", Status: 422, Detail: "Fix the fields listed in errors and send the request again.", Code: code, Errors: errs})
}

// WriteJSON sends a JSON response with the given status.
func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// NotFound answers 404 as a problem.
func NotFound(w http.ResponseWriter, _ *http.Request) {
	WriteProblem(w, http.StatusNotFound, "not_found", "Not found", "No such resource.")
}

// MethodNotAllowed answers 405 as a problem.
func MethodNotAllowed(w http.ResponseWriter, _ *http.Request) {
	WriteProblem(w, http.StatusMethodNotAllowed, "method_not_allowed", "Method not allowed", "This resource does not support that method.")
}

// DecodeStrict reads a JSON body of at most 1 MB into v and refuses unknown fields. It writes the 400 itself and returns false on failure.
func DecodeStrict(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		WriteProblem(w, http.StatusBadRequest, "bad_request", "The request could not be read", "Send valid JSON with only the documented fields.")
		return false
	}
	return true
}
