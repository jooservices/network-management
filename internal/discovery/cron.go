package discovery

import (
	"fmt"
	"strconv"
	"strings"
	"time"
)

// cronSpec is a 5-field cron expression: minute hour day-of-month month day-of-week (0 or 7 is Sunday).
type cronSpec struct {
	min, hour, dom, mon, dow [64]bool
	domAny, dowAny           bool
}

func parseCron(expr string) (*cronSpec, error) {
	f := strings.Fields(expr)
	if len(f) != 5 {
		return nil, fmt.Errorf("use five fields: minute hour day-of-month month day-of-week")
	}
	c := &cronSpec{}
	var err error
	if _, err = parseCronField(f[0], 0, 59, &c.min); err != nil {
		return nil, err
	}
	if _, err = parseCronField(f[1], 0, 23, &c.hour); err != nil {
		return nil, err
	}
	if c.domAny, err = parseCronField(f[2], 1, 31, &c.dom); err != nil {
		return nil, err
	}
	if _, err = parseCronField(f[3], 1, 12, &c.mon); err != nil {
		return nil, err
	}
	if c.dowAny, err = parseCronField(f[4], 0, 7, &c.dow); err != nil {
		return nil, err
	}
	if c.dow[7] {
		c.dow[0] = true
	}
	return c, nil
}

func parseCronField(f string, lo, hi int, set *[64]bool) (any bool, err error) {
	if f == "*" {
		for i := lo; i <= hi; i++ {
			set[i] = true
		}
		return true, nil
	}
	for _, part := range strings.Split(f, ",") {
		step := 1
		if i := strings.Index(part, "/"); i >= 0 {
			s, err := strconv.Atoi(part[i+1:])
			if err != nil || s < 1 {
				return false, fmt.Errorf("bad step in %q", f)
			}
			step, part = s, part[:i]
		}
		a, b := lo, hi
		if part != "*" {
			if i := strings.Index(part, "-"); i >= 0 {
				x, err1 := strconv.Atoi(part[:i])
				y, err2 := strconv.Atoi(part[i+1:])
				if err1 != nil || err2 != nil {
					return false, fmt.Errorf("bad range in %q", f)
				}
				a, b = x, y
			} else {
				x, err := strconv.Atoi(part)
				if err != nil {
					return false, fmt.Errorf("bad value in %q", f)
				}
				a, b = x, x
			}
		}
		if a < lo || b > hi || a > b {
			return false, fmt.Errorf("%q is outside %d-%d", f, lo, hi)
		}
		for i := a; i <= b; i += step {
			set[i] = true
		}
	}
	return false, nil
}

func (c *cronSpec) matches(t time.Time) bool {
	if !c.min[t.Minute()] || !c.hour[t.Hour()] || !c.mon[int(t.Month())] {
		return false
	}
	dom, dow := c.dom[t.Day()], c.dow[int(t.Weekday())]
	switch {
	case c.domAny && c.dowAny:
		return true
	case c.domAny:
		return dow
	case c.dowAny:
		return dom
	}
	return dom || dow
}

// nextCron returns the next minute strictly after from that the expression matches, in loc.
func nextCron(expr string, from time.Time, loc *time.Location) (time.Time, error) {
	c, err := parseCron(expr)
	if err != nil {
		return time.Time{}, err
	}
	if loc == nil {
		loc = time.UTC
	}
	t := from.In(loc).Truncate(time.Minute).Add(time.Minute)
	limit := t.AddDate(1, 0, 0)
	for t.Before(limit) {
		if c.matches(t) {
			return t.UTC(), nil
		}
		t = t.Add(time.Minute)
	}
	return time.Time{}, fmt.Errorf("that cron expression does not match in the next year")
}
