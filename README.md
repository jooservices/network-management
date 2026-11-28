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

## Run it

```bash
make dev      # starts PostgreSQL, Prometheus and Grafana (unless NETMGMT_DATABASE_URL / NETMGMT_PROMETHEUS_URL point elsewhere), the backend with air hot reload and Vite (http://127.0.0.1:5173)
make dev-keys # creates the development vault key .tmp/dev.kek (make dev runs it)
make image    # builds the application image netmgmt:dev
make test     # Go tests; set NETMGMT_TEST_DATABASE_URL to include the database tests
make lint     # go vet, gofmt check and the web linter
make build    # web app + single binary in bin/netmgmt
```

Open <http://localhost:8080/api/v1/health/ready> to see that the service is up. Configuration is read from the environment
(`.env.example` lists every `NETMGMT_*` variable) and optionally from a YAML file named by `NETMGMT_CONFIG` (the environment wins; an unknown key in the file is an error).

The binary has these commands: `netmgmt serve` (also the default with no command), `netmgmt migrate up|down|status`, `netmgmt version`, `netmgmt setup token`, `netmgmt kek create`, `netmgmt vault rotate-kek` and `netmgmt seed sample-lab` and `netmgmt diag icmp <ip>` (one ICMP echo; needs the `NET_RAW` capability, see `docs/ops/install.md`).
