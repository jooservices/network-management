#!/usr/bin/env bash
# `make dev`: the services that are not provided from outside (compose), then the backend with air hot reload and Vite (JOONETM-306).
#   NETMGMT_DATABASE_URL set   -> PostgreSQL is not started (the external one is used)
#   NETMGMT_PROMETHEUS_URL set -> Prometheus and Grafana are not started
# The local PostgreSQL password is generated once and kept in .tmp/ (ignored by Git); it is never written to a tracked file.
set -Eeuo pipefail
set -m # every background job gets its own process group, so one signal stops a tool and the programs it started
cd "$(dirname "$0")/.."
mkdir -p .tmp/bin
pw_file=.tmp/dev-postgres-password
[[ -s "$pw_file" ]] || { umask 077; head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$pw_file"; }
POSTGRES_PASSWORD="$(cat "$pw_file")"
export POSTGRES_PASSWORD
services=()
[[ -n "${NETMGMT_DATABASE_URL:-}" ]] || services+=(postgres)
[[ -n "${NETMGMT_PROMETHEUS_URL:-}" ]] || services+=(prometheus grafana)
if (( ${#services[@]} )); then
  docker compose -f deploy/compose/dev.yml up -d --wait "${services[@]}"
fi
export NETMGMT_DATABASE_URL="${NETMGMT_DATABASE_URL:-postgres://netmgmt:${POSTGRES_PASSWORD}@127.0.0.1:55432/netmgmt?sslmode=disable}"
export NETMGMT_PROMETHEUS_URL="${NETMGMT_PROMETHEUS_URL:-http://127.0.0.1:59090}"
export NETMGMT_KEK_FILE="${NETMGMT_KEK_FILE:-.tmp/dev.kek}"

air_version=v1.67.4
GOBIN="$PWD/.tmp/bin" go install "github.com/air-verse/air@${air_version}"

pids=()
stop() { trap - EXIT INT TERM; for p in "${pids[@]}"; do kill -TERM -- "-$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap stop EXIT INT TERM
(cd web && exec npm run dev) & pids+=($!)
.tmp/bin/air -c .air.toml & pids+=($!)
wait -n
