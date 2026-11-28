# network-management

Network Management helps a small team see and understand its own network: it finds devices, keeps an inventory, stores the
passwords for them in an encrypted vault, draws the topology, and shows whether each device is up. It only reads from devices;
it never changes them.

Version 1 is a rewrite in Go (backend), PostgreSQL (data) and React (web). The work is tracked in Jira project JOONETM
(epic JOONETM-273 explains how to read it).

## Where things are

| Path | What | Produced by |
|---|---|---|
| `docs/README.md` | Index of every product document | JOONETM-576 |
| `docs/design/` | The approved UI prototype and its coverage table | JOONETM-302, JOONETM-303 |
| `docs/adr/` | Architecture decisions, one short file each | JOONETM-289 |
| `docs/CONVENTIONS.md` | How we write code, branches, commits and tickets | JOONETM-286 |
| `deploy/lab/` | The simulated device lab used by tests | JOONETM-519 |

## Install

See `docs/ops/` (install, upgrade, backup, the vault key). A release is a `v*` tag: the release workflow builds the image and the GitHub release.

## What you need

Tool versions this was verified with (2026-11-28, Linux): Go 1.27.3, Node 26.13.0 with npm 11.20.0 (Node 24 or newer), Docker 29.9.2 with
Compose v5.6.1, GNU Make 4.3, git. `make` installs the web dependencies (`npm ci` in `web/`) by itself the first time it needs them.

## Run it

```bash
make dev        # starts PostgreSQL 18, Prometheus and Grafana (unless NETMGMT_DATABASE_URL / NETMGMT_PROMETHEUS_URL point elsewhere),
                # the backend with air hot reload and Vite; open http://127.0.0.1:5173
make dev-down   # stops the services make dev started (the data stays in Docker volumes)
make dev-keys   # creates the development vault key .tmp/dev.kek (make dev runs it)
make test       # Go tests and web tests; database tests are skipped unless NETMGMT_TEST_DATABASE_URL is set
make test-db    # every Go test including the database tests, against the PostgreSQL of docker compose (started when needed)
make lint       # go vet, gofmt check and the web linter
make generate   # regenerates the Go, TypeScript and MSW code from api/openapi.yaml
make build      # web app + single binary in bin/netmgmt
make image      # builds the application image netmgmt:dev
```

On a new database the app opens the first-run setup wizard (it asks for the setup token that `make dev` prints in its log, or that
`netmgmt setup token` prints). After sign-in the backend version is shown in the environment badge of the app shell, and it is always at <http://127.0.0.1:5173/api/v1/version>.
`make dev` stops when you press Ctrl+C.

### Using services that run elsewhere

When a PostgreSQL or a Prometheus already runs on another machine (a Mac that must not run infrastructure containers, for example),
set the address before `make dev`; the matching compose service is then not started:

```bash
export NETMGMT_DATABASE_URL='postgres://<user>:<password>@<host>:5432/<database>?sslmode=disable'
export NETMGMT_PROMETHEUS_URL='http://<host>:9090'
make dev
```

Open <http://localhost:8080/api/v1/health/ready> to see that the backend is up. Configuration is read from the environment
(`.env.example` lists every `NETMGMT_*` variable) and optionally from a YAML file named by `NETMGMT_CONFIG` (the environment wins; an unknown key in the file is an error).

The binary has these commands: `netmgmt serve` (also the default with no command), `netmgmt migrate up|down|status`, `netmgmt version`, `netmgmt setup token`, `netmgmt kek create`, `netmgmt vault rotate-kek` and `netmgmt seed sample-lab` and `netmgmt diag icmp <ip>` (one ICMP echo; needs the `NET_RAW` capability, see `docs/ops/install.md`).

## Licence

MIT. See `LICENSE`.
