package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const mod = "github.com/jooservices/network-management/"

// profile has: a (4 of 5 statements = 80%), b (1 of 4 = 25%), c (0 of 2 = 0%), d only generated code, e fully covered.
const profile = `mode: atomic
` + mod + `a/a.go:1.1,2.2 3 1
` + mod + `a/a.go:3.1,4.2 1 0
` + mod + `a/b.go:1.1,2.2 1 1
` + mod + `b/b.go:1.1,2.2 1 1
` + mod + `b/b.go:3.1,4.2 3 0
` + mod + `c/c.go:1.1,2.2 2 0
` + mod + `d/api.gen.go:1.1,2.2 9 0
` + mod + `e/e.go:1.1,2.2 5 7
`

func write(t *testing.T, name, body string) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func gate(t *testing.T, args ...string) (string, error) {
	t.Helper()
	var out bytes.Buffer
	err := run(args, &out)
	return out.String(), err
}

func TestAChangedPackageAtTheMinimumPasses(t *testing.T) {
	p := write(t, "c.out", profile)
	out, err := gate(t, "-profile", p, mod+"a", mod+"e")
	if err != nil || !strings.Contains(out, mod+"a") || !strings.Contains(out, "ok (at least 80%)") {
		t.Fatalf("a package of exactly 80%% and a full one pass: %v\n%s", err, out)
	}
}

func TestAChangedPackageBelowTheMinimumFailsUnlessInTheBaseline(t *testing.T) {
	p := write(t, "c.out", profile)
	out, err := gate(t, "-profile", p, mod+"b")
	if err == nil || !strings.Contains(out, "FAIL") || !strings.Contains(out, "not in the baseline") {
		t.Fatalf("an unlisted low package fails: %v\n%s", err, out)
	}
	base := write(t, "base.txt", "# below the minimum today\n"+mod+"b 25.0  # a comment\n\n")
	out, err = gate(t, "-profile", p, "-baseline", base, mod+"b")
	if err != nil || !strings.Contains(out, "baseline 25.0%, not lower") {
		t.Fatalf("a listed package that did not go down passes: %v\n%s", err, out)
	}
}

func TestAListedPackageThatWentDownFails(t *testing.T) {
	p := write(t, "c.out", profile)
	base := write(t, "base.txt", mod+"b 60\n")
	out, err := gate(t, "-profile", p, "-baseline", base, mod+"b")
	if err == nil || !strings.Contains(out, "went down from the baseline of 60.0%") {
		t.Fatalf("coverage below the baseline fails: %v\n%s", err, out)
	}
}

func TestGeneratedFilesAreNotCountedAndUnknownPackagesAreSkipped(t *testing.T) {
	p := write(t, "c.out", profile)
	out, err := gate(t, "-profile", p, mod+"d", mod+"nothing")
	if err != nil || strings.Count(out, "no statements measured") != 2 {
		t.Fatalf("a package of only generated code and a package without a profile are not measured: %v\n%s", err, out)
	}
	out, err = gate(t, "-profile", p, "-exclude", `^$`, mod+"d")
	if err == nil || !strings.Contains(out, "FAIL") {
		t.Fatalf("with nothing excluded the generated file counts: %v\n%s", err, out)
	}
}

func TestTheSummaryIsAppendedAsATable(t *testing.T) {
	p := write(t, "c.out", profile)
	sum := write(t, "summary.md", "existing\n")
	if _, err := gate(t, "-profile", p, "-summary", sum, mod+"e", mod+"c"); err == nil {
		t.Fatal("c is below the minimum")
	}
	b, _ := os.ReadFile(sum)
	s := string(b)
	if !strings.HasPrefix(s, "existing\n") || !strings.Contains(s, "| `"+mod+"c` | 0.0% | FAIL") || !strings.Contains(s, "| `"+mod+"e` | 100.0% | ok") {
		t.Fatalf("summary:\n%s", s)
	}
	if _, err := gate(t, "-profile", p, "-summary", sum); err != nil {
		t.Fatal("no changed package is not a failure")
	}
	b, _ = os.ReadFile(sum)
	if !strings.Contains(string(b), "no Go package changed") {
		t.Fatalf("summary without packages:\n%s", b)
	}
}

func TestBadInputIsReported(t *testing.T) {
	good := write(t, "c.out", profile)
	for name, args := range map[string][]string{
		"missing profile":  {"-profile", filepath.Join(t.TempDir(), "none")},
		"missing baseline": {"-profile", good, "-baseline", filepath.Join(t.TempDir(), "none")},
		"bad flag":         {"-nope"},
		"bad exclude":      {"-profile", good, "-exclude", "("},
		"bad summary path": {"-profile", good, "-summary", filepath.Join(t.TempDir(), "dir", "x.md"), mod + "a"},
		"profile no colon": {"-profile", write(t, "p1", "mode: set\nnonsense\n")},
		"profile numbers":  {"-profile", write(t, "p2", "mode: set\nf.go:1.1,2.2 x y\n")},
		"baseline fields":  {"-profile", good, "-baseline", write(t, "b1", "only-one-field\n")},
		"baseline number":  {"-profile", good, "-baseline", write(t, "b2", "pkg not-a-number\n")},
	} {
		if _, err := gate(t, args...); err == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

func TestEmptyPackagesCountAsFullyCovered(t *testing.T) {
	if (counts{}).percent() != 100 {
		t.Fatal("a package without statements has nothing to cover")
	}
}
