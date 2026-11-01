// Package fingerprint maps observations of a host to a catalog identity and a confidence score.
//
// Rules are data. Catalog hints (sysObjectID prefixes, MAC OUI, LLDP strings) are extra rules with fixed weights.
// For one identity, confidence = floor(100 × (1 − ∏(1 − wᵢ/100))), capped at 100.
package fingerprint

import (
	"math"
	"regexp"
	"sort"
	"strings"
)

// Observation is what discovery learned about one address. Empty fields are unknown, not negative.
type Observation struct {
	IP          string `json:"ip,omitempty"`
	MAC         string `json:"mac,omitempty"`
	SysName     string `json:"sys_name,omitempty"`
	SysObjectID string `json:"sys_object_id,omitempty"`
	SysDescr    string `json:"sys_descr,omitempty"`
	HTTPTitle   string `json:"http_title,omitempty"`
	SSHBanner   string `json:"ssh_banner,omitempty"`
	LLDP        string `json:"lldp,omitempty"`
	EntityModel string `json:"entity_model,omitempty"`
	Serial      string `json:"serial,omitempty"`
	Firmware    string `json:"firmware,omitempty"`
	OpenPorts   []int  `json:"open_ports,omitempty"`
}

// Match is the AND of every field that is set. A rule with no positive field matches nothing.
type Match struct {
	SysObjectIDPrefix    string   `json:"sysobjectid_prefix,omitempty"`
	NotSysObjectIDPrefix string   `json:"not_sysobjectid_prefix,omitempty"`
	SysDescr             string   `json:"sysdescr,omitempty"`
	NotSysDescr          string   `json:"not_sysdescr,omitempty"`
	OUI                  []string `json:"oui,omitempty"`
	NotOUI               []string `json:"not_oui,omitempty"`
	OpenPorts            []int    `json:"open_ports,omitempty"`
	HTTPTitle            string   `json:"http_title,omitempty"`
	SSHBanner            string   `json:"ssh_banner,omitempty"`
	LLDP                 string   `json:"lldp,omitempty"`
	EntityModel          string   `json:"entity_model,omitempty"`
}

// Output is the catalog identity a rule votes for, plus the regex group names to read.
type Output struct {
	Vendor        string `json:"vendor,omitempty"`
	Series        string `json:"series,omitempty"`
	Model         string `json:"model,omitempty"`
	Platform      string `json:"platform,omitempty"`
	VendorName    string `json:"vendor_name,omitempty"`
	SeriesName    string `json:"series_name,omitempty"`
	ModelName     string `json:"model_name,omitempty"`
	PlatformName  string `json:"platform_name,omitempty"`
	Category      string `json:"category,omitempty"`
	FirmwareGroup string `json:"firmware_group,omitempty"`
	SerialGroup   string `json:"serial_group,omitempty"`
}

// Rule is one fingerprint rule. Source is "pack" or "local". Weight is 1..100.
type Rule struct {
	ID     string `json:"id"`
	Source string `json:"source,omitempty"`
	Weight int    `json:"weight"`
	Match  Match  `json:"match"`
	Output Output `json:"output"`
}

// Hint is one catalog model used as a built-in rule.
type Hint struct {
	Model, Vendor, Series, Platform                 string
	ModelName, VendorName, SeriesName, PlatformName string
	Category                                        string
	SysOIDs, OUIs, LLDPs                            []string
}

// Evidence is one rule or catalog hint that voted.
type Evidence struct {
	Source string `json:"source"`
	Weight int    `json:"weight"`
	Model  string `json:"model,omitempty"`
}

// Identity is one possible device identity and how sure the engine is.
type Identity struct {
	Vendor, Series, Model, Platform                 string
	VendorName, SeriesName, ModelName, PlatformName string
	Category                                        string
	Firmware                                        string
	Serial                                          string
	Confidence                                      int
	Evidence                                        []Evidence
}

// Result is the ranking. Conflict is set when two different models both score 50 or more;
// a conflict is never auto-applied. Tie is set when the top score is shared by two models.
type Result struct {
	Best     *Identity
	All      []Identity
	Conflict bool
	Tie      bool
}

type acc struct {
	id Identity
}

// Evaluate ranks identities for one observation.
func Evaluate(obs Observation, rules []Rule, hints []Hint) Result {
	by := map[string]*acc{}
	for _, h := range hintVotes(obs, hints) {
		add(by, h.id, h.weight, h.source)
	}
	for _, rule := range rules {
		groups, ok := rule.matches(obs)
		if !ok {
			continue
		}
		id := identityFrom(rule.Output)
		if rule.Output.FirmwareGroup != "" {
			id.Firmware = groups[rule.Output.FirmwareGroup]
		}
		if rule.Output.SerialGroup != "" {
			id.Serial = groups[rule.Output.SerialGroup]
		}
		if id.Firmware == "" {
			id.Firmware = obs.Firmware
		}
		if id.Serial == "" {
			id.Serial = obs.Serial
		}
		add(by, id, rule.Weight, "rule:"+rule.ID)
	}
	if obs.Serial != "" || obs.Firmware != "" {
		for _, a := range by {
			if a.id.Serial == "" {
				a.id.Serial = obs.Serial
			}
			if a.id.Firmware == "" {
				a.id.Firmware = obs.Firmware
			}
		}
	}
	all := make([]Identity, 0, len(by))
	for _, a := range by {
		all = append(all, a.id)
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].Confidence != all[j].Confidence {
			return all[i].Confidence > all[j].Confidence
		}
		return all[i].Model < all[j].Model
	})
	res := Result{All: all}
	if len(all) > 0 {
		best := all[0]
		res.Best = &best
	}
	var topModel int
	topModels := map[string]bool{}
	for _, id := range all {
		if id.Model == "" {
			continue
		}
		if id.Confidence > topModel {
			topModel = id.Confidence
			topModels = map[string]bool{id.Model: true}
		} else if id.Confidence == topModel {
			topModels[id.Model] = true
		}
		if id.Confidence >= 50 {
			for _, other := range all {
				if other.Model != "" && other.Model != id.Model && other.Confidence >= 50 {
					res.Conflict = true
				}
			}
		}
	}
	res.Tie = len(topModels) > 1
	if res.Tie && topModel >= 50 {
		res.Conflict = true
	}
	return res
}

type vote struct {
	id     Identity
	weight int
	source string
}

func hintVotes(obs Observation, hints []Hint) []vote {
	var out []vote
	if p := longestOID(obs.SysObjectID, hints); p > 0 {
		var hit []Hint
		for _, h := range hints {
			for _, prefix := range h.SysOIDs {
				if oidHasPrefix(obs.SysObjectID, prefix) && len(strings.Trim(prefix, ".")) == p {
					hit = append(hit, h)
					break
				}
			}
		}
		out = append(out, votesFor(uniqueModels(hit), 85, 0, "catalog:sysobjectid")...)
	}
	if oui := ouiKey(obs.MAC); oui != "" {
		var hit []Hint
		for _, h := range hints {
			for _, o := range h.OUIs {
				if ouiKey(o) == oui {
					hit = append(hit, h)
					break
				}
			}
		}
		out = append(out, votesFor(uniqueModels(hit), 60, 20, "catalog:oui")...)
	}
	blob := strings.ToLower(obs.LLDP + "\n" + obs.SysDescr)
	if strings.TrimSpace(blob) != "" {
		var hit []Hint
		for _, h := range hints {
			for _, s := range h.LLDPs {
				if s != "" && strings.Contains(blob, strings.ToLower(s)) {
					hit = append(hit, h)
					break
				}
			}
		}
		out = append(out, votesFor(uniqueModels(hit), 70, 25, "catalog:lldp")...)
	}
	return out
}

func votesFor(models []Hint, uniqueW, sharedW int, source string) []vote {
	if len(models) == 0 {
		return nil
	}
	w := sharedW
	if len(models) == 1 {
		w = uniqueW
	}
	if w <= 0 {
		return nil
	}
	out := make([]vote, 0, len(models))
	for _, h := range models {
		out = append(out, vote{id: Identity{
			Vendor: h.Vendor, Series: h.Series, Model: h.Model, Platform: h.Platform,
			VendorName: h.VendorName, SeriesName: h.SeriesName, ModelName: h.ModelName, PlatformName: h.PlatformName,
			Category: h.Category,
		}, weight: w, source: source})
	}
	return out
}

func longestOID(oid string, hints []Hint) int {
	best := 0
	for _, h := range hints {
		for _, p := range h.SysOIDs {
			if oidHasPrefix(oid, p) && len(strings.Trim(p, ".")) > best {
				best = len(strings.Trim(p, "."))
			}
		}
	}
	return best
}

func uniqueModels(in []Hint) []Hint {
	seen := map[string]bool{}
	var out []Hint
	for _, h := range in {
		if h.Model == "" || seen[h.Model] {
			continue
		}
		seen[h.Model] = true
		out = append(out, h)
	}
	return out
}

func add(by map[string]*acc, id Identity, weight int, source string) {
	if weight < 1 {
		return
	}
	if weight > 100 {
		weight = 100
	}
	key := id.Model
	if key == "" {
		key = "vendor:" + id.Vendor
	}
	if key == "vendor:" {
		return
	}
	a := by[key]
	if a == nil {
		a = &acc{id: id}
		by[key] = a
	} else {
		fill(&a.id, id)
	}
	a.id.Evidence = append(a.id.Evidence, Evidence{Source: source, Weight: weight, Model: id.Model})
	weights := make([]int, len(a.id.Evidence))
	for i, e := range a.id.Evidence {
		weights[i] = e.Weight
	}
	a.id.Confidence = combine(weights)
}

func fill(dst *Identity, src Identity) {
	if dst.Vendor == "" {
		dst.Vendor = src.Vendor
	}
	if dst.Series == "" {
		dst.Series = src.Series
	}
	if dst.Model == "" {
		dst.Model = src.Model
	}
	if dst.Platform == "" {
		dst.Platform = src.Platform
	}
	if dst.VendorName == "" {
		dst.VendorName = src.VendorName
	}
	if dst.SeriesName == "" {
		dst.SeriesName = src.SeriesName
	}
	if dst.ModelName == "" {
		dst.ModelName = src.ModelName
	}
	if dst.PlatformName == "" {
		dst.PlatformName = src.PlatformName
	}
	if dst.Category == "" {
		dst.Category = src.Category
	}
	if dst.Firmware == "" {
		dst.Firmware = src.Firmware
	}
	if dst.Serial == "" {
		dst.Serial = src.Serial
	}
}

func identityFrom(o Output) Identity {
	return Identity{
		Vendor: o.Vendor, Series: o.Series, Model: o.Model, Platform: o.Platform,
		VendorName: o.VendorName, SeriesName: o.SeriesName, ModelName: o.ModelName, PlatformName: o.PlatformName,
		Category: o.Category,
	}
}

// combine is floor(100 × (1 − ∏(1 − w/100))), capped at 100.
func combine(weights []int) int {
	if len(weights) == 0 {
		return 0
	}
	prod := 1.0
	for _, w := range weights {
		if w < 0 {
			w = 0
		}
		if w > 100 {
			w = 100
		}
		prod *= 1 - float64(w)/100
	}
	c := int(math.Floor(100 * (1 - prod)))
	if c > 100 {
		return 100
	}
	if c < 0 {
		return 0
	}
	return c
}

func (r Rule) matches(obs Observation) (map[string]string, bool) {
	if r.Weight < 1 || r.Weight > 100 {
		return nil, false
	}
	positive := false
	groups := map[string]string{}
	take := func(g map[string]string) {
		for k, v := range g {
			if groups[k] == "" {
				groups[k] = v
			}
		}
	}
	if r.Match.SysObjectIDPrefix != "" {
		positive = true
		if !oidHasPrefix(obs.SysObjectID, r.Match.SysObjectIDPrefix) {
			return nil, false
		}
	}
	if r.Match.NotSysObjectIDPrefix != "" && oidHasPrefix(obs.SysObjectID, r.Match.NotSysObjectIDPrefix) {
		return nil, false
	}
	if r.Match.SysDescr != "" {
		positive = true
		g, ok := regexMatch(r.Match.SysDescr, obs.SysDescr)
		if !ok {
			return nil, false
		}
		take(g)
	}
	if r.Match.NotSysDescr != "" {
		if _, ok := regexMatch(r.Match.NotSysDescr, obs.SysDescr); ok {
			return nil, false
		}
	}
	if len(r.Match.OUI) > 0 {
		positive = true
		got := ouiKey(obs.MAC)
		found := false
		for _, o := range r.Match.OUI {
			if ouiKey(o) == got && got != "" {
				found = true
			}
		}
		if !found {
			return nil, false
		}
	}
	if len(r.Match.NotOUI) > 0 {
		got := ouiKey(obs.MAC)
		for _, o := range r.Match.NotOUI {
			if got != "" && ouiKey(o) == got {
				return nil, false
			}
		}
	}
	if len(r.Match.OpenPorts) > 0 {
		positive = true
		have := map[int]bool{}
		for _, p := range obs.OpenPorts {
			have[p] = true
		}
		for _, p := range r.Match.OpenPorts {
			if !have[p] {
				return nil, false
			}
		}
	}
	if r.Match.HTTPTitle != "" {
		positive = true
		g, ok := regexMatch(r.Match.HTTPTitle, obs.HTTPTitle)
		if !ok {
			return nil, false
		}
		take(g)
	}
	if r.Match.SSHBanner != "" {
		positive = true
		g, ok := regexMatch(r.Match.SSHBanner, obs.SSHBanner)
		if !ok {
			return nil, false
		}
		take(g)
	}
	if r.Match.LLDP != "" {
		positive = true
		g, ok := regexMatch(r.Match.LLDP, obs.LLDP)
		if !ok {
			return nil, false
		}
		take(g)
	}
	if r.Match.EntityModel != "" {
		positive = true
		g, ok := regexMatch(r.Match.EntityModel, obs.EntityModel)
		if !ok {
			return nil, false
		}
		take(g)
	}
	if !positive {
		return nil, false
	}
	return groups, true
}

func regexMatch(pattern, value string) (map[string]string, bool) {
	if strings.TrimSpace(value) == "" {
		return nil, false
	}
	re, err := regexp.Compile(pattern)
	if err != nil {
		return nil, false
	}
	m := re.FindStringSubmatch(value)
	if m == nil {
		return nil, false
	}
	g := map[string]string{}
	for i, name := range re.SubexpNames() {
		if name != "" && i < len(m) {
			g[name] = m[i]
		}
	}
	return g, true
}

func oidHasPrefix(oid, prefix string) bool {
	oid = strings.Trim(strings.TrimSpace(oid), ".")
	prefix = strings.Trim(strings.TrimSpace(prefix), ".")
	if oid == "" || prefix == "" {
		return false
	}
	return oid == prefix || strings.HasPrefix(oid, prefix+".")
}

// ouiKey is the first three bytes of a MAC or OUI, lower-case hex without separators.
func ouiKey(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if (r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') {
			b.WriteRune(r)
		}
	}
	h := b.String()
	if len(h) < 6 {
		return ""
	}
	return h[:6]
}
