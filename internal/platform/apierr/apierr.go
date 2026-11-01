// Package apierr holds the errors a module returns and the one place that turns them into RFC 9457 responses.
package apierr

import (
	"errors"
	"net/http"

	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

// Validation carries every invalid field of a request (HTTP 422).
type Validation struct{ Errors []nhttp.FieldError }

func (v *Validation) Error() string { return "validation failed" }

// Field starts a Validation with one error.
func Field(field, code, msg string) *Validation {
	return &Validation{Errors: []nhttp.FieldError{{Field: field, Code: code, Message: msg}}}
}

// Add appends another error.
func (v *Validation) Add(field, code, msg string) {
	v.Errors = append(v.Errors, nhttp.FieldError{Field: field, Code: code, Message: msg})
}

// Empty reports whether nothing was added.
func (v *Validation) Empty() bool { return len(v.Errors) == 0 }

// Problem is an error with a fixed HTTP status and stable code.
type Problem struct {
	Status int
	Code   string
	Title  string
	Detail string
}

func (p *Problem) Error() string { return p.Code }

// New builds a Problem.
func New(status int, code, title, detail string) *Problem {
	return &Problem{status, code, title, detail}
}

// Common problems.
var (
	NotFound             = New(http.StatusNotFound, "not_found", "Not found", "No such resource.")
	Forbidden            = New(http.StatusForbidden, "forbidden", "You do not have access", "Your role does not allow this. Ask an Owner.")
	PreconditionRequired = New(http.StatusPreconditionRequired, "precondition_required", "Send If-Match", "Send the ETag you last read in the If-Match header so changes are not overwritten.")
	PreconditionFailed   = New(http.StatusPreconditionFailed, "version_conflict", "Someone else changed this", "Someone else changed this record. Reload to see their changes.")
)

// Conflict builds a 409 problem.
func Conflict(code, title, detail string) *Problem {
	return New(http.StatusConflict, code, title, detail)
}

// Write sends the response for err and reports whether it knew the error. Unknown errors become a generic 500 and are not shown.
func Write(w http.ResponseWriter, err error) {
	var v *Validation
	var p *Problem
	switch {
	case errors.As(err, &v):
		nhttp.WriteValidation(w, v.Errors)
	case errors.As(err, &p):
		nhttp.WriteProblem(w, p.Status, p.Code, p.Title, p.Detail)
	default:
		nhttp.WriteProblem(w, http.StatusInternalServerError, "internal_error", "Something went wrong", "The server hit an unexpected error. Try again; if it keeps happening, give the request id to the administrator.")
	}
}
