// Package version holds the build identity. The three values are set at build time with -ldflags.
package version

var (
	Version = "0.0.0-dev"
	Commit  = "dev"
	Built   = "1970-01-01T00:00:00Z"
)

// Info is what GET /api/v1/version returns.
type Info struct {
	Version string `json:"version"`
	Commit  string `json:"commit"`
	Built   string `json:"built"`
}

// Get returns the identity of this build.
func Get() Info { return Info{Version: Version, Commit: Commit, Built: Built} }
