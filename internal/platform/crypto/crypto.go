// Package crypto seals secrets with envelope encryption.
//
// Every secret gets its own random data key (DEK, AES-256-GCM). The DEK is wrapped by the key-encryption key (KEK), which is
// kept outside the database (a file, or later a key service). Losing the KEK means losing every secret, so rotation re-wraps
// the DEKs and never touches the stored data.
package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
)

const keySize = 32

var (
	// ErrWrongKey is returned when an envelope cannot be opened with the key it names.
	ErrWrongKey = errors.New("crypto: the key does not match this envelope")
	// ErrTampered is returned when the data or its context was changed after sealing.
	ErrTampered = errors.New("crypto: the sealed data failed its integrity check")
)

// KEK is a key-encryption key and its short id.
type KEK struct {
	ID  string
	key [keySize]byte
}

// NewKEK builds a KEK from 32 raw bytes. The id is the first 8 hex digits of the SHA-256 of the key, so it can be shown safely.
func NewKEK(raw []byte) (*KEK, error) {
	if len(raw) != keySize {
		return nil, fmt.Errorf("crypto: a KEK must be %d bytes, got %d", keySize, len(raw))
	}
	k := &KEK{}
	copy(k.key[:], raw)
	sum := sha256.Sum256(raw)
	k.ID = hex.EncodeToString(sum[:4])
	return k, nil
}

// GenerateKEK returns a new random KEK.
func GenerateKEK() (*KEK, error) {
	raw := make([]byte, keySize)
	if _, err := io.ReadFull(rand.Reader, raw); err != nil {
		return nil, err
	}
	return NewKEK(raw)
}

// Base64 is the key as it is written to a key file. Treat the result as a secret.
func (k *KEK) Base64() string { return base64.StdEncoding.EncodeToString(k.key[:]) }

// LoadKEKFile reads a base64 KEK from path. The file must not be readable by group or others.
func LoadKEKFile(path string) (*KEK, error) {
	st, err := os.Stat(path)
	if err != nil {
		return nil, fmt.Errorf("crypto: read KEK file: %w", err)
	}
	if st.Mode().Perm()&0o077 != 0 {
		return nil, fmt.Errorf("crypto: KEK file %s must not be readable by group or others (mode %o); run chmod 600", path, st.Mode().Perm())
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("crypto: read KEK file: %w", err)
	}
	raw, err := base64.StdEncoding.DecodeString(string(trimSpace(b)))
	if err != nil {
		return nil, errors.New("crypto: KEK file is not valid base64")
	}
	return NewKEK(raw)
}

// SaveKEKFile writes the KEK to path with mode 0600. It refuses to overwrite an existing file.
func SaveKEKFile(path string, k *KEK) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return fmt.Errorf("crypto: create KEK file: %w", err)
	}
	defer f.Close()
	_, err = f.WriteString(base64.StdEncoding.EncodeToString(k.key[:]) + "\n")
	return err
}

func trimSpace(b []byte) []byte {
	for len(b) > 0 && (b[len(b)-1] == '\n' || b[len(b)-1] == '\r' || b[len(b)-1] == ' ') {
		b = b[:len(b)-1]
	}
	return b
}

// Envelope is a sealed secret. Store it as the bytes returned by Marshal.
type Envelope struct {
	V          int    `json:"v"`
	KEKID      string `json:"kek"`
	WrappedDEK []byte `json:"wdek"`
	WrapNonce  []byte `json:"wn"`
	Nonce      []byte `json:"n"`
	Ciphertext []byte `json:"c"`
}

func gcm(key []byte) (cipher.AEAD, error) {
	b, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(b)
}

// Seal encrypts plaintext. aad binds the envelope to its owner (for example the credential id) so it cannot be moved to another row.
func Seal(kek *KEK, plaintext, aad []byte) (*Envelope, error) {
	dek := make([]byte, keySize)
	if _, err := io.ReadFull(rand.Reader, dek); err != nil {
		return nil, err
	}
	defer zero(dek)
	data, err := gcm(dek)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, data.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, err
	}
	wrap, err := gcm(kek.key[:])
	if err != nil {
		return nil, err
	}
	wn := make([]byte, wrap.NonceSize())
	if _, err := io.ReadFull(rand.Reader, wn); err != nil {
		return nil, err
	}
	return &Envelope{V: 1, KEKID: kek.ID, WrapNonce: wn, WrappedDEK: wrap.Seal(nil, wn, dek, []byte(kek.ID)), Nonce: nonce, Ciphertext: data.Seal(nil, nonce, plaintext, aad)}, nil
}

// Open decrypts an envelope with the KEK it was sealed with.
func Open(kek *KEK, e *Envelope, aad []byte) ([]byte, error) {
	if e.KEKID != kek.ID {
		return nil, ErrWrongKey
	}
	dek, err := unwrap(kek, e)
	if err != nil {
		return nil, err
	}
	defer zero(dek)
	data, err := gcm(dek)
	if err != nil {
		return nil, err
	}
	pt, err := data.Open(nil, e.Nonce, e.Ciphertext, aad)
	if err != nil {
		return nil, ErrTampered
	}
	return pt, nil
}

func unwrap(kek *KEK, e *Envelope) ([]byte, error) {
	wrap, err := gcm(kek.key[:])
	if err != nil {
		return nil, err
	}
	dek, err := wrap.Open(nil, e.WrapNonce, e.WrappedDEK, []byte(e.KEKID))
	if err != nil {
		return nil, ErrWrongKey
	}
	return dek, nil
}

// Rewrap moves an envelope from the old KEK to the new one without touching the encrypted data.
func Rewrap(oldKEK, newKEK *KEK, e *Envelope) (*Envelope, error) {
	if e.KEKID != oldKEK.ID {
		return nil, ErrWrongKey
	}
	dek, err := unwrap(oldKEK, e)
	if err != nil {
		return nil, err
	}
	defer zero(dek)
	wrap, err := gcm(newKEK.key[:])
	if err != nil {
		return nil, err
	}
	wn := make([]byte, wrap.NonceSize())
	if _, err := io.ReadFull(rand.Reader, wn); err != nil {
		return nil, err
	}
	out := *e
	out.KEKID = newKEK.ID
	out.WrapNonce = wn
	out.WrappedDEK = wrap.Seal(nil, wn, dek, []byte(newKEK.ID))
	return &out, nil
}

// Marshal serialises an envelope for storage.
func (e *Envelope) Marshal() ([]byte, error) { return json.Marshal(e) }

// ParseEnvelope reads an envelope written by Marshal.
func ParseEnvelope(b []byte) (*Envelope, error) {
	var e Envelope
	if err := json.Unmarshal(b, &e); err != nil || e.V != 1 {
		return nil, errors.New("crypto: not a sealed envelope")
	}
	return &e, nil
}

func zero(b []byte) {
	for i := range b {
		b[i] = 0
	}
}
