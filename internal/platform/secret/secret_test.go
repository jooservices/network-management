package secret_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"strings"
	"testing"

	"github.com/jooservices/network-management/internal/platform/secret"
)

const value = "lab-only-Sup3rSecret!"

func TestSecretNeverLeaks(t *testing.T) {
	s := secret.New(value)
	forms := map[string]string{
		"String":  s.String(),
		"%s":      fmt.Sprintf("%s", s),
		"%v":      fmt.Sprintf("%v", s),
		"%+v":     fmt.Sprintf("%+v", s),
		"%#v":     fmt.Sprintf("%#v", s),
		"%q":      fmt.Sprintf("%q", s),
		"nested":  fmt.Sprintf("%+v", struct{ Password secret.Secret }{s}),
		"pointer": fmt.Sprintf("%v", &s),
	}
	for name, got := range forms {
		if strings.Contains(got, value) {
			t.Errorf("%s leaked the secret: %q", name, got)
		}
	}
	if s.Reveal() != value {
		t.Fatal("Reveal must return the real value")
	}
}

func TestSecretJSONAndText(t *testing.T) {
	b, err := json.Marshal(map[string]any{"password": secret.New(value)})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(b), value) {
		t.Fatalf("json leaked the secret: %s", b)
	}
	var back struct{ P secret.Secret }
	if err := json.Unmarshal([]byte(`{"P":"abc"}`), &back); err != nil || back.P.Reveal() != "abc" {
		t.Fatalf("unmarshal text must keep the value: %v %q", err, back.P.Reveal())
	}
}

func TestSecretInLogs(t *testing.T) {
	var buf bytes.Buffer
	l := slog.New(slog.NewJSONHandler(&buf, nil))
	l.Info("test", "token", secret.New(value), slog.Group("g", "inner", secret.New(value)))
	if strings.Contains(buf.String(), value) {
		t.Fatalf("log leaked the secret: %s", buf.String())
	}
	if !strings.Contains(buf.String(), "[redacted]") {
		t.Fatalf("log must show the redaction marker: %s", buf.String())
	}
}

func TestRedactAndIsSet(t *testing.T) {
	if secret.Redact("") != "" || secret.Redact("x") != "[redacted]" {
		t.Fatal("Redact")
	}
	if secret.New("").IsSet() || !secret.New("x").IsSet() {
		t.Fatal("IsSet")
	}
}
