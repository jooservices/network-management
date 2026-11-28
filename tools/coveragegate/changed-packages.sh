#!/usr/bin/env bash
# Prints the import paths of the Go packages whose files changed since origin/<base> (default develop), one per line.
set -Eeuo pipefail
base="${1:-develop}"
module="$(go list -m)"
git diff --name-only --diff-filter=d "origin/${base}...HEAD" -- '*.go' | while read -r file; do
  dir="$(dirname "$file")"
  if [ "$dir" = "." ]; then echo "$module"; else echo "$module/$dir"; fi
done | sort -u
