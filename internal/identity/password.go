// Package identity covers first-run setup, sign-in with TOTP, sessions, CSRF protection, roles and users.
package identity

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"

	"golang.org/x/crypto/argon2"
)

// Argon2 parameters follow the OWASP recommendation (m=19 MiB, t=2, p=1).
type argonParams struct {
	Memory  uint32
	Time    uint32
	Threads uint8
	KeyLen  uint32
}

var defaultArgon = argonParams{Memory: 19456, Time: 2, Threads: 1, KeyLen: 32}

// HashPassword returns an encoded argon2id hash.
func HashPassword(pw string) (string, error) { return hashWith(pw, defaultArgon) }

func hashWith(pw string, p argonParams) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	h := argon2.IDKey([]byte(pw), salt, p.Time, p.Memory, p.Threads, p.KeyLen)
	return fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s", p.Memory, p.Time, p.Threads, base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(h)), nil
}

// VerifyPassword compares in constant time. An empty or malformed hash never matches.
func VerifyPassword(pw, encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 6 || parts[1] != "argon2id" {
		return false
	}
	var p argonParams
	if _, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &p.Memory, &p.Time, &p.Threads); err != nil {
		return false
	}
	salt, err1 := base64.RawStdEncoding.DecodeString(parts[4])
	want, err2 := base64.RawStdEncoding.DecodeString(parts[5])
	if err1 != nil || err2 != nil || len(want) == 0 {
		return false
	}
	got := argon2.IDKey([]byte(pw), salt, p.Time, p.Memory, p.Threads, uint32(len(want)))
	return subtle.ConstantTimeCompare(got, want) == 1
}

// A throw-away hash used so an unknown email costs the same time as a wrong password.
var dummyHash, _ = HashPassword("not-a-real-password")

var ErrWeakPassword = errors.New("password_weak")

var common = map[string]bool{}

func init() {
	for _, p := range strings.Fields(`password password1 password12 password123 password1234 password12345 password123456 passw0rd123456
		123456789012 1234567890123 qwertyuiop12 qwertyuiop123 qwerty123456 qwertyuiopas letmein123456 welcome12345 welcome123456 administrator
		administrator1 admin1234567 admin12345678 changeme1234 changeme12345 iloveyou1234 iloveyou12345 abc123456789 abcdefghijkl
		111111111111 000000000000 123123123123 trustno1trustno1 monkey123456 dragon123456 football1234 baseball1234 letmein12345`) {
		common[p] = true
	}
}

// CheckPassword refuses passwords that are too short or on the common list.
func CheckPassword(pw string) error {
	if len([]rune(pw)) < 12 {
		return fmt.Errorf("%w: use at least 12 characters", ErrWeakPassword)
	}
	if common[strings.ToLower(pw)] {
		return fmt.Errorf("%w: that password is on the list of passwords everyone tries first", ErrWeakPassword)
	}
	return nil
}
