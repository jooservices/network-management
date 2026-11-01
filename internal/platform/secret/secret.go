// Package secret holds the Secret type: a string that can never leak by accident.
//
// A Secret prints as "[redacted]" in every text, JSON, log and fmt form. The only way to read it is Reveal, and a lint rule
// (see docs/CONVENTIONS.md) lists the packages that may call it.
package secret

import (
	"context"
	"fmt"
	"log/slog"
)

const redacted = "[redacted]"

// Secret is a value that must not appear in logs, errors, API responses or test output.
type Secret struct{ v string }

// New wraps a value.
func New(v string) Secret { return Secret{v: v} }

// Reveal returns the real value. Call it only where the value is really used (for example, opening a database connection).
func (s Secret) Reveal() string { return s.v }

// IsSet reports whether the secret holds a value, without exposing it.
func (s Secret) IsSet() bool { return s.v != "" }

func (s Secret) String() string                { return redacted }
func (s Secret) GoString() string              { return redacted }
func (s Secret) MarshalText() ([]byte, error)  { return []byte(redacted), nil }
func (s Secret) MarshalJSON() ([]byte, error)  { return []byte(`"` + redacted + `"`), nil }
func (s Secret) LogValue() slog.Value          { return slog.StringValue(redacted) }
func (s Secret) Format(f fmt.State, _ rune)    { _, _ = f.Write([]byte(redacted)) }
func (s *Secret) UnmarshalText(b []byte) error { s.v = string(b); return nil }

// Compile-time checks that the type keeps its redaction promises.
var (
	_ slog.LogValuer = Secret{}
	_ fmt.Formatter  = Secret{}
	_ fmt.Stringer   = Secret{}
)

// Redact returns "[redacted]" for a non-empty value and "" otherwise. Use it when you only hold a plain string.
func Redact(v string) string {
	if v == "" {
		return ""
	}
	return redacted
}

var _ = context.Background
