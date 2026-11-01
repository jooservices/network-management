#!/usr/bin/env bash
# Local development: start only the services that are not provided from outside, then run the backend.
#   NETMGMT_DATABASE_URL set   -> PostgreSQL is not started (the external one is used)
#   NETMGMT_PROMETHEUS_URL set -> Prometheus is not started
# The local PostgreSQL password is generated once and kept in .tmp/ (ignored by Git); it is never written to a tracked file.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
mkdir -p .tmp
pw_file=.tmp/dev-postgres-password
[[ -s "$pw_file" ]] || { umask 077; head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$pw_file"; }
POSTGRES_PASSWORD="$(cat "$pw_file")"
export POSTGRES_PASSWORD
services=()
[[ -n "${NETMGMT_DATABASE_URL:-}" ]] || services+=(postgres)
[[ -n "${NETMGMT_PROMETHEUS_URL:-}" ]] || services+=(prometheus grafana)
if (( ${#services[@]} )); then
  docker compose -f deploy/compose.yaml up -d --wait "${services[@]}"
fi
export NETMGMT_DATABASE_URL="${NETMGMT_DATABASE_URL:-postgres://netmgmt:${POSTGRES_PASSWORD}@127.0.0.1:55432/netmgmt?sslmode=disable}"
export NETMGMT_PROMETHEUS_URL="${NETMGMT_PROMETHEUS_URL:-http://127.0.0.1:59090}"
exec go run ./cmd/netmgmt
