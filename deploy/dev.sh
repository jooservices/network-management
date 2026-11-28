#!/usr/bin/env bash
# Local development (JOONETM-306, JOONETM-568). Usage: deploy/dev.sh [up|down|test-db]
#   up       (default, `make dev`) the services that are not provided from outside (compose), then the backend with air hot reload
#            and Vite.  NETMGMT_DATABASE_URL set -> PostgreSQL is not started (the external one is used);
#            NETMGMT_PROMETHEUS_URL set -> Prometheus and Grafana are not started.
#   down     (`make dev-down`) stop the compose services; the data stays in the volumes (`docker compose ... down -v` deletes it).
#   test-db  (`make test-db`) start the compose PostgreSQL and run every Go test, the database tests included.
# The local PostgreSQL password is generated once and kept in .tmp/ (ignored by Git); it is never written to a tracked file.
set -Eeuo pipefail
cd "$(dirname "$0")/.."
compose=(docker compose -f deploy/compose/dev.yml)

load_password() {
  mkdir -p .tmp/bin
  local pw_file=.tmp/dev-postgres-password
  [[ -s "$pw_file" ]] || { umask 077; head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$pw_file"; }
  POSTGRES_PASSWORD="$(cat "$pw_file")"
  export POSTGRES_PASSWORD
}

up() {
  set -m # every background job gets its own process group, so one signal stops a tool and the programs it started
  load_password
  local services=()
  [[ -n "${NETMGMT_DATABASE_URL:-}" ]] || services+=(postgres)
  [[ -n "${NETMGMT_PROMETHEUS_URL:-}" ]] || services+=(prometheus grafana)
  if (( ${#services[@]} )); then
    "${compose[@]}" up -d --wait "${services[@]}"
  fi
  export NETMGMT_DATABASE_URL="${NETMGMT_DATABASE_URL:-postgres://netmgmt:${POSTGRES_PASSWORD}@127.0.0.1:55432/netmgmt?sslmode=disable}"
  export NETMGMT_PROMETHEUS_URL="${NETMGMT_PROMETHEUS_URL:-http://127.0.0.1:59090}"
  export NETMGMT_KEK_FILE="${NETMGMT_KEK_FILE:-.tmp/dev.kek}"

  local air_version=v1.67.4
  GOBIN="$PWD/.tmp/bin" go install "github.com/air-verse/air@${air_version}"

  local pids=()
  stop() { trap - EXIT INT TERM; for p in "${pids[@]}"; do kill -TERM -- "-$p" 2>/dev/null || true; done; wait 2>/dev/null || true; }
  trap stop EXIT INT TERM
  (cd web && exec npm run dev) & pids+=($!)
  .tmp/bin/air -c .air.toml & pids+=($!)
  wait -n
}

down() {
  load_password
  "${compose[@]}" down
}

test_db() {
  load_password
  "${compose[@]}" up -d --wait postgres
  export NETMGMT_TEST_DATABASE_URL="postgres://netmgmt:${POSTGRES_PASSWORD}@127.0.0.1:55432/netmgmt?sslmode=disable"
  exec go test -race -count=1 ./...
}

case "${1:-up}" in
  up) up ;;
  down) down ;;
  test-db) test_db ;;
  *) echo "usage: deploy/dev.sh [up|down|test-db]" >&2; exit 2 ;;
esac
