// Package log builds the service logger: JSON lines through log/slog.
package log

import (
	"io"
	"log/slog"
	"strings"
)

// New returns a JSON logger at the given level (debug, info, warn, error). Unknown levels fall back to info.
func New(w io.Writer, level string) *slog.Logger {
	var l slog.Level
	switch level {
	case "debug":
		l = slog.LevelDebug
	case "warn":
		l = slog.LevelWarn
	case "error":
		l = slog.LevelError
	default:
		l = slog.LevelInfo
	}
	return slog.New(slog.NewJSONHandler(w, &slog.HandlerOptions{Level: l, ReplaceAttr: redact}))
}

// redactedKeys are attribute names whose values never reach a log line, whatever group they sit in.
var redactedKeys = []string{"password", "passwd", "token", "community", "authkey", "privkey", "apikey", "api_key", "secret", "authorization", "cookie", "totp"}

func redact(_ []string, a slog.Attr) slog.Attr {
	k := strings.ToLower(strings.ReplaceAll(a.Key, "-", ""))
	for _, bad := range redactedKeys {
		if strings.Contains(k, strings.ReplaceAll(bad, "_", "")) || strings.Contains(k, bad) {
			return slog.String(a.Key, "[redacted]")
		}
	}
	return a
}
