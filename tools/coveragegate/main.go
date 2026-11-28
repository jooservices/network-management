// Command coveragegate checks the coverage of the Go packages that a pull request changed (JOONETM-307).
//
// A changed package must reach the minimum (80% by default). A package that is below it today is listed in a baseline file with its
// current coverage: it may not go down, and its line is removed once it reaches the minimum. Generated files are not counted.
//
//	go test -covermode=atomic -coverprofile=coverage.out ./...
//	go run ./tools/coveragegate -profile coverage.out -baseline tools/coveragegate/baseline.txt <changed import paths...>
package main

import (
	"bufio"
	"flag"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

type counts struct{ statements, covered int }

func (c counts) percent() float64 {
	if c.statements == 0 {
		return 100
	}
	return float64(c.covered) * 100 / float64(c.statements)
}

func main() {
	if err := run(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "coveragegate:", err)
		os.Exit(1)
	}
}

func run(args []string, out io.Writer) error {
	fs := flag.NewFlagSet("coveragegate", flag.ContinueOnError)
	profile := fs.String("profile", "coverage.out", "Go coverage profile")
	minimum := fs.Float64("min", 80, "minimum coverage of a changed package, in percent")
	baselinePath := fs.String("baseline", "", "file with `import-path percent` lines for packages that are below the minimum today")
	exclude := fs.String("exclude", `\.gen\.go$|/node_modules/`, "regular expression of file names that are not counted")
	summary := fs.String("summary", "", "append a markdown table to this file (for example $GITHUB_STEP_SUMMARY)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	skip, err := regexp.Compile(*exclude)
	if err != nil {
		return fmt.Errorf("bad -exclude: %w", err)
	}
	perPackage, err := readProfile(*profile, skip)
	if err != nil {
		return err
	}
	baseline, err := readBaseline(*baselinePath)
	if err != nil {
		return err
	}
	return check(fs.Args(), perPackage, baseline, *minimum, out, *summary)
}

// readProfile sums the statements and the covered statements of every package of the profile.
func readProfile(name string, skip *regexp.Regexp) (map[string]counts, error) {
	f, err := os.Open(filepath.Clean(name))
	if err != nil {
		return nil, fmt.Errorf("read the coverage profile: %w", err)
	}
	defer func() { _ = f.Close() }()
	result := map[string]counts{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := sc.Text()
		if strings.HasPrefix(line, "mode:") || strings.TrimSpace(line) == "" {
			continue
		}
		// file.go:12.3,14.4 2 1
		colon := strings.LastIndex(line, ":")
		fields := strings.Fields(line[colon+1:])
		if colon < 0 || len(fields) != 3 {
			return nil, fmt.Errorf("bad profile line %q", line)
		}
		file := line[:colon]
		if skip.MatchString(file) {
			continue
		}
		statements, err1 := strconv.Atoi(fields[1])
		hits, err2 := strconv.Atoi(fields[2])
		if err1 != nil || err2 != nil {
			return nil, fmt.Errorf("bad profile line %q", line)
		}
		c := result[path.Dir(file)]
		c.statements += statements
		if hits > 0 {
			c.covered += statements
		}
		result[path.Dir(file)] = c
	}
	return result, sc.Err()
}

// readBaseline reads `import-path percent` lines; `#` starts a comment. An empty name means no baseline.
func readBaseline(name string) (map[string]float64, error) {
	baseline := map[string]float64{}
	if name == "" {
		return baseline, nil
	}
	f, err := os.Open(filepath.Clean(name))
	if err != nil {
		return nil, fmt.Errorf("read the baseline: %w", err)
	}
	defer func() { _ = f.Close() }()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line, _, _ := strings.Cut(sc.Text(), "#")
		fields := strings.Fields(line)
		if len(fields) == 0 {
			continue
		}
		if len(fields) != 2 {
			return nil, fmt.Errorf("bad baseline line %q", sc.Text())
		}
		v, err := strconv.ParseFloat(fields[1], 64)
		if err != nil {
			return nil, fmt.Errorf("bad baseline line %q", sc.Text())
		}
		baseline[fields[0]] = v
	}
	return baseline, sc.Err()
}

type row struct {
	pkg     string
	percent float64
	verdict string
	failed  bool
}

func check(changed []string, perPackage map[string]counts, baseline map[string]float64, minimum float64, out io.Writer, summary string) error {
	sort.Strings(changed)
	var rows []row
	for _, pkg := range changed {
		c, ok := perPackage[pkg]
		switch {
		case !ok || c.statements == 0:
			rows = append(rows, row{pkg: pkg, verdict: "no statements measured"})
		case c.percent() >= minimum:
			rows = append(rows, row{pkg: pkg, percent: c.percent(), verdict: fmt.Sprintf("ok (at least %.0f%%)", minimum)})
		default:
			rows = append(rows, belowMinimum(pkg, c.percent(), baseline))
		}
	}
	failures := 0
	for _, r := range rows {
		_, _ = fmt.Fprintf(out, "%-8s %6.1f%%  %s  %s\n", status(r), r.percent, r.pkg, r.verdict)
		if r.failed {
			failures++
		}
	}
	if err := writeSummary(summary, rows, minimum); err != nil {
		return err
	}
	if failures > 0 {
		return fmt.Errorf("%d changed package(s) below the coverage gate", failures)
	}
	return nil
}

func belowMinimum(pkg string, percent float64, baseline map[string]float64) row {
	base, listed := baseline[pkg]
	switch {
	case !listed:
		return row{pkg: pkg, percent: percent, failed: true, verdict: "below the minimum and not in the baseline"}
	case percent+0.05 < base:
		return row{pkg: pkg, percent: percent, failed: true, verdict: fmt.Sprintf("went down from the baseline of %.1f%%", base)}
	default:
		return row{pkg: pkg, percent: percent, verdict: fmt.Sprintf("baseline %.1f%%, not lower", base)}
	}
}

func status(r row) string {
	if r.failed {
		return "FAIL"
	}
	return "ok"
}

func writeSummary(name string, rows []row, minimum float64) error {
	if name == "" {
		return nil
	}
	var b strings.Builder
	fmt.Fprintf(&b, "### Coverage of the changed Go packages (minimum %.0f%%)\n\n| Package | Coverage | Result |\n|---|---|---|\n", minimum)
	for _, r := range rows {
		fmt.Fprintf(&b, "| `%s` | %.1f%% | %s %s |\n", r.pkg, r.percent, status(r), r.verdict)
	}
	if len(rows) == 0 {
		b.WriteString("| none | | no Go package changed |\n")
	}
	b.WriteString("\n")
	f, err := os.OpenFile(filepath.Clean(name), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return fmt.Errorf("write the summary: %w", err)
	}
	if _, err := f.WriteString(b.String()); err != nil {
		_ = f.Close()
		return fmt.Errorf("write the summary: %w", err)
	}
	return f.Close()
}
