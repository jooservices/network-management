// Package migrations embeds the SQL migrations so the single binary can apply them at start-up.
//
// Rule (expand/contract): a migration must keep the previous released image working on the new schema. Never drop or rename a
// column in the same release that stops using it.
package migrations

import "embed"

// FS holds every *.sql migration, applied in file-name order by goose.
//
//go:embed *.sql
var FS embed.FS
