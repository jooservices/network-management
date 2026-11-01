package identity

import (
	"context"
	"encoding/json"
	"time"

	"github.com/jooservices/network-management/internal/platform/apierr"
)

// Preferences are the per-person display settings stored with the user.
var themes = map[string]bool{"system": true, "light": true, "dark": true}

func defaultPrefs() map[string]any {
	return map[string]any{"time_zone": nil, "theme": "system", "ui": map[string]any{}}
}

func (s *Service) preferences(ctx context.Context, userID string) map[string]any {
	out := defaultPrefs()
	var raw []byte
	if err := s.pool.QueryRow(ctx, `SELECT preferences FROM users WHERE id::text=$1`, userID).Scan(&raw); err != nil {
		return out
	}
	var stored map[string]any
	if json.Unmarshal(raw, &stored) == nil {
		for k, v := range stored {
			out[k] = v
		}
	}
	return out
}

// SetPreferences changes the caller's preferences. theme is system, light or dark; time_zone is an IANA name or null; ui is a
// free object of at most 8 KB for the screens to remember things like table columns. Only the keys sent change.
func (s *Service) SetPreferences(ctx context.Context, p *Principal, in map[string]any) (map[string]any, error) {
	bad := &apierr.Validation{}
	cur := s.preferences(ctx, p.UserID)
	for k, v := range in {
		switch k {
		case "theme":
			t, _ := v.(string)
			if !themes[t] {
				bad.Add("theme", "invalid", "Choose system, light or dark.")
				continue
			}
			cur[k] = t
		case "time_zone":
			if v == nil {
				cur[k] = nil
				continue
			}
			z, _ := v.(string)
			if _, err := time.LoadLocation(z); err != nil || z == "" {
				bad.Add("time_zone", "invalid", "Use a name such as Asia/Ho_Chi_Minh, or null to follow the organisation.")
				continue
			}
			cur[k] = z
		case "ui":
			obj, ok := v.(map[string]any)
			if b, _ := json.Marshal(v); !ok || len(b) > 8<<10 {
				bad.Add("ui", "invalid", "Send an object of at most 8 KB.")
				continue
			}
			cur[k] = obj
		default:
			bad.Add(k, "unknown", "There is no such preference.")
		}
	}
	if !bad.Empty() {
		return nil, bad
	}
	raw, _ := json.Marshal(cur)
	if _, err := s.pool.Exec(ctx, `UPDATE users SET preferences=$2 WHERE id::text=$1`, p.UserID, raw); err != nil {
		return nil, err
	}
	return cur, nil
}

// orgTimeZone is the organisation's IANA time zone, the one people without their own preference see times in.
func (s *Service) orgTimeZone(ctx context.Context) string {
	if s.OrgTimeZone != nil {
		if z := s.OrgTimeZone(ctx); z != "" {
			return z
		}
	}
	return "UTC"
}
