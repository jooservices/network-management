package crypto_test

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jooservices/network-management/internal/platform/crypto"
)

func kek(t *testing.T) *crypto.KEK {
	t.Helper()
	k, err := crypto.GenerateKEK()
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func TestSealOpenRoundTrip(t *testing.T) {
	k := kek(t)
	e, err := crypto.Seal(k, []byte("lab-only-pw"), []byte("cred-1"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(e.Ciphertext, []byte("lab-only-pw")) {
		t.Fatal("ciphertext must not contain the plaintext")
	}
	got, err := crypto.Open(k, e, []byte("cred-1"))
	if err != nil || string(got) != "lab-only-pw" {
		t.Fatalf("open: %q %v", got, err)
	}
}

func TestSameSecretSealsDifferently(t *testing.T) {
	k := kek(t)
	a, _ := crypto.Seal(k, []byte("x"), nil)
	b, _ := crypto.Seal(k, []byte("x"), nil)
	if bytes.Equal(a.Ciphertext, b.Ciphertext) || bytes.Equal(a.WrappedDEK, b.WrappedDEK) {
		t.Fatal("each seal must use a fresh DEK and nonce")
	}
}

func TestAADBindsEnvelopeToItsOwner(t *testing.T) {
	k := kek(t)
	e, _ := crypto.Seal(k, []byte("x"), []byte("cred-1"))
	if _, err := crypto.Open(k, e, []byte("cred-2")); !errors.Is(err, crypto.ErrTampered) {
		t.Fatalf("moving an envelope to another owner must fail: %v", err)
	}
}

func TestTamperingAndWrongKey(t *testing.T) {
	k := kek(t)
	e, _ := crypto.Seal(k, []byte("x"), nil)
	e.Ciphertext[0] ^= 0xff
	if _, err := crypto.Open(k, e, nil); !errors.Is(err, crypto.ErrTampered) {
		t.Fatalf("tampered ciphertext: %v", err)
	}
	e2, _ := crypto.Seal(k, []byte("x"), nil)
	if _, err := crypto.Open(kek(t), e2, nil); !errors.Is(err, crypto.ErrWrongKey) {
		t.Fatalf("wrong key: %v", err)
	}
}

func TestRewrapKeepsDataAndChangesKey(t *testing.T) {
	oldK, newK := kek(t), kek(t)
	e, _ := crypto.Seal(oldK, []byte("keep-me"), []byte("a"))
	e2, err := crypto.Rewrap(oldK, newK, e)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(e.Ciphertext, e2.Ciphertext) || e2.KEKID != newK.ID {
		t.Fatal("rewrap must keep the ciphertext and point at the new key")
	}
	if _, err := crypto.Open(oldK, e2, []byte("a")); err == nil {
		t.Fatal("old key must no longer open the rewrapped envelope")
	}
	if got, err := crypto.Open(newK, e2, []byte("a")); err != nil || string(got) != "keep-me" {
		t.Fatalf("new key must open it: %q %v", got, err)
	}
}

func TestEnvelopeMarshalRoundTrip(t *testing.T) {
	k := kek(t)
	e, _ := crypto.Seal(k, []byte("x"), nil)
	b, _ := e.Marshal()
	back, err := crypto.ParseEnvelope(b)
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := crypto.Open(k, back, nil); string(got) != "x" {
		t.Fatal("parsed envelope must open")
	}
	if _, err := crypto.ParseEnvelope([]byte("nope")); err == nil {
		t.Fatal("garbage must be refused")
	}
}

func TestKEKFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "kek")
	k := kek(t)
	if err := crypto.SaveKEKFile(p, k); err != nil {
		t.Fatal(err)
	}
	if err := crypto.SaveKEKFile(p, k); err == nil {
		t.Fatal("must not overwrite an existing key file")
	}
	back, err := crypto.LoadKEKFile(p)
	if err != nil || back.ID != k.ID {
		t.Fatalf("load: %v", err)
	}
	if err := os.Chmod(p, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := crypto.LoadKEKFile(p); err == nil || !strings.Contains(err.Error(), "chmod 600") {
		t.Fatalf("a world-readable key file must be refused: %v", err)
	}
	if _, err := crypto.NewKEK([]byte("short")); err == nil {
		t.Fatal("short key must be refused")
	}
}
