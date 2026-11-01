// Package webui embeds the built web app so one binary serves the API and the pages.
package webui

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

// FS returns the built app, rooted at its index.html. `make build` copies web/dist into internal/webui/dist first; the
// committed placeholder keeps the Go build working before the web app exists.
func FS() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		return nil
	}
	return sub
}
