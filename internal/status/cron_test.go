package status

import (
	"math"
	"testing"
	"time"
)

func TestCron(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Ho_Chi_Minh")
	c, err := parseCron("0 3 * * 0")
	if err != nil {
		t.Fatal(err)
	}
	sun3 := time.Date(2026, 11, 1, 3, 30, 0, 0, loc) // 1 Nov 2026 is a Sunday
	if !c.activeAt(sun3, time.Hour, loc) || c.activeAt(sun3.Add(40*time.Minute), time.Hour, loc) || c.activeAt(sun3.AddDate(0, 0, 1), time.Hour, loc) {
		t.Fatal("weekly slot")
	}
	for _, bad := range []string{"", "* * * *", "61 * * * *", "* 25 * * *", "*/0 * * * *", "a * * * *", "5-2 * * * *"} {
		if _, err := parseCron(bad); err == nil {
			t.Errorf("%q must be refused", bad)
		}
	}
	s, _ := parseCron("*/15 9-17 * * 1-5")
	if !s.matches(time.Date(2026, 11, 2, 9, 45, 0, 0, time.UTC)) || s.matches(time.Date(2026, 11, 2, 9, 40, 0, 0, time.UTC)) || s.matches(time.Date(2026, 11, 1, 9, 45, 0, 0, time.UTC)) {
		t.Fatal("steps, ranges and weekdays")
	}
	if sun, _ := parseCron("0 0 * * 7"); !sun.matches(time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatal("7 means Sunday")
	}
}

func TestUptimeFormula(t *testing.T) {
	now := time.Date(2026, 11, 1, 12, 0, 0, 0, time.UTC)
	h := func(n int) time.Time { return now.Add(-time.Duration(n) * time.Hour) }
	ptr := func(t time.Time) *time.Time { return &t }
	evs := []Event{
		{State: "online", Started: h(10), Ended: ptr(h(6))},                         // 4 h up
		{State: "offline", Reason: "icmp_timeout", Started: h(6), Ended: ptr(h(5))}, // 1 h down
		{State: "maintenance", Started: h(5), Ended: ptr(h(4))},                     // excluded
		{State: "offline", Reason: "powered_off", Started: h(4), Ended: ptr(h(3))},  // excluded
		{State: "offline", Reason: "parent_down", Started: h(3), Ended: ptr(h(2))},  // 1 h down (unreachable counts as down)
		{State: "degraded", Started: h(2)},                                          // 2 h up (open until now)
	}
	got := uptime(evs, h(10), now, now)
	if got == nil || math.Abs(*got-75) > 0.001 { // 6 up / (6 up + 2 down)
		t.Fatalf("uptime: %v", got)
	}
	if uptime([]Event{{State: "unknown", Started: h(3)}}, h(3), now, now) != nil {
		t.Fatal("nothing measurable gives null")
	}
	if g := uptime(evs, h(1), now, now); g == nil || *g != 100 {
		t.Fatalf("clipped to the period: %v", g)
	}
}

func TestJitterSpread(t *testing.T) {
	buckets := make([]int, 30)
	const n = 2000
	for i := 0; i < n; i++ {
		id := time.Duration(i).String() + "-node-" + string(rune('a'+i%26))
		buckets[int(jitter(id, 30*time.Second)/time.Second)]++
	}
	avg := float64(n) / 30
	for s, c := range buckets {
		if float64(c) > 2*avg {
			t.Fatalf("second %d carries %d checks (average %.0f)", s, c, avg)
		}
	}
}
