package identity

import (
	"strings"
	"testing"
	"time"
)

func TestPasswordHashAndVerify(t *testing.T) {
	h, err := HashPassword("correct-horse-battery")
	if err != nil || !strings.HasPrefix(h, "$argon2id$v=19$m=19456,t=2,p=1$") {
		t.Fatalf("hash: %q %v", h, err)
	}
	if !VerifyPassword("correct-horse-battery", h) || VerifyPassword("wrong", h) || VerifyPassword("x", "") || VerifyPassword("x", "garbage") {
		t.Fatal("verify")
	}
	h2, _ := HashPassword("correct-horse-battery")
	if h == h2 {
		t.Fatal("salt must differ")
	}
}

func TestCheckPassword(t *testing.T) {
	for pw, ok := range map[string]bool{"short-pw": false, "12345678901": false, "password12345": false, "Password12345": false, "correct-horse-battery": true, "a-long-enough-one": true} {
		if (CheckPassword(pw) == nil) != ok {
			t.Errorf("%q: want ok=%v", pw, ok)
		}
	}
}

// RFC 6238 appendix B test vectors (SHA-1, secret "12345678901234567890"), truncated to 6 digits.
func TestTOTPMatchesRFC6238(t *testing.T) {
	secret := b32.EncodeToString([]byte("12345678901234567890"))
	for unix, want := range map[int64]string{59: "287082", 1111111109: "081804", 1111111111: "050471", 1234567890: "005924", 2000000000: "279037"} {
		got, err := TOTPCode(secret, time.Unix(unix, 0))
		if err != nil || got != want {
			t.Errorf("t=%d want %s got %s %v", unix, want, got, err)
		}
	}
}

func TestVerifyTOTPAllowsOneStepOfDrift(t *testing.T) {
	secret, _ := NewTOTPSecret()
	now := time.Unix(1700000000, 0)
	cur, _ := TOTPCode(secret, now)
	prev, _ := TOTPCode(secret, now.Add(-30*time.Second))
	old, _ := TOTPCode(secret, now.Add(-90*time.Second))
	if !VerifyTOTP(secret, cur, now) || !VerifyTOTP(secret, prev, now) {
		t.Fatal("current and previous step must pass")
	}
	if VerifyTOTP(secret, old, now) || VerifyTOTP(secret, "12345", now) || VerifyTOTP(secret, "abcdef", now) || VerifyTOTP("!!", cur, now) {
		t.Fatal("old, malformed and wrong codes must fail")
	}
	if !strings.HasPrefix(OTPAuthURI("Network Management", "a@b.c", secret), "otpauth://totp/Network%20Management:a@b.c?secret=") {
		t.Fatal(OTPAuthURI("Network Management", "a@b.c", secret))
	}
}
