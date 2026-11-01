package vault

import (
	"context"
	"crypto/sha256"
	"strings"
	"unicode"

	"github.com/google/uuid"
)

// weakSecret says whether a secret is easy to guess: short, or made of fewer than three kinds of character. A pasted private key is
// never called weak, and the well-known SNMP communities always are.
func weakSecret(kind, plain string) bool {
	if strings.HasPrefix(strings.TrimSpace(plain), "-----BEGIN") {
		return false
	}
	if kind == "snmp-v2c" {
		switch strings.ToLower(plain) {
		case "public", "private", "community":
			return true
		}
	}
	if len([]rune(plain)) < 12 {
		return true
	}
	var lower, upper, digit, other bool
	for _, r := range plain {
		switch {
		case unicode.IsLower(r):
			lower = true
		case unicode.IsUpper(r):
			upper = true
		case unicode.IsDigit(r):
			digit = true
		default:
			other = true
		}
	}
	n := 0
	for _, b := range []bool{lower, upper, digit, other} {
		if b {
			n++
		}
	}
	return n < 3
}

// attachHealth fills Health on the given credentials. Reuse is judged across every credential in the vault, so it opens each current
// secret in memory, compares fingerprints and forgets them; no secret leaves this function.
func (s *Service) attachHealth(ctx context.Context, list []Credential) error {
	if len(list) == 0 {
		return nil
	}
	rows, err := s.pool.Query(ctx, `SELECT id, kind, version, secret FROM credentials`)
	if err != nil {
		return err
	}
	defer rows.Close()
	type fact struct {
		weak bool
		sum  [32]byte
	}
	facts := map[string]fact{}
	count := map[[32]byte]int{}
	for rows.Next() {
		var id uuid.UUID
		var kind string
		var ver int
		var env []byte
		if err := rows.Scan(&id, &kind, &ver, &env); err != nil {
			return err
		}
		sec, err := s.openSecret(env, id, ver)
		if err != nil {
			continue
		}
		plain := sec.Reveal()
		f := fact{weak: weakSecret(kind, plain), sum: sha256.Sum256([]byte(plain))}
		facts[id.String()] = f
		count[f.sum]++
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for i := range list {
		c := &list[i]
		c.Health = []string{}
		f, ok := facts[c.ID]
		if ok && f.weak {
			c.Health = append(c.Health, "weak")
		}
		if ok && count[f.sum] > 1 {
			c.Health = append(c.Health, "reused")
		}
		if c.Overdue {
			c.Health = append(c.Health, "expired")
		}
	}
	return nil
}
