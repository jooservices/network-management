# ADR 0007: Deployment shapes and the develop environment

- Status: accepted (decision authority delegated per JOONETM-287 AC4)
- Ticket: JOONETM-301, part of JOONETM-289
- Date: 2026-11-29

## Context

Network Management is one Go server with the web application embedded (`internal/webui/embed.go`) and one PostgreSQL 18
database (ADR 0002). It is read-only toward devices. Two things must be fixed before the automation tickets can be built:
how the application is shipped and configured, and where and how every merge into `develop` is deployed and checked.

Two facts shape the choice. First, the process sends ICMP echo as a non-root user, which needs the Linux capability
`NET_RAW` (`Dockerfile:27-30`, `docs/ops/install.md:54-67`). Second, development and QA must never depend on a real network
(`docs/decisions-v1.md` items 3, 25, 26): they scan only the simulated lab of JOONETM-519, which runs on the develop host.
Checks that need production belong to the production acceptance of JOONETM-508.

## Decision

### 1. Shapes of the application

1. **Docker image, the default.** A three-stage build: Node 24 builds the web app, Go 1.27 builds the binary with
   `CGO_ENABLED=0 go build -trimpath`, and the final stage is `gcr.io/distroless/static-debian12:nonroot`, running as
   `USER nonroot`, `ENTRYPOINT ["/netmgmt"]`, `EXPOSE 8080` (`Dockerfile:2,9,22-26,32-36`). The build runs `setcap cap_net_raw+ep`
   on the binary (`Dockerfile:30`). The container must keep `NET_RAW`: Linux refuses to start a program whose file capability
   is not in the container set, so without it the whole binary fails to start (`exec /netmgmt: operation not permitted`), not
   only the ICMP checks (`Dockerfile:27-29`, `docs/ops/install.md:61-63`). CI proves both cases with `make image-icmp-test`
   (`.github/workflows/ci.yml:60-65`, `Makefile:42-45`). Release images are published to
   `ghcr.io/jooservices/network-management` on a `v*` tag (`.github/workflows/release.yml:3-4,23-33`).
2. **Single static binary.** `make build` writes `bin/netmgmt` (`Makefile:101-102`); the web app is embedded, so one file is
   enough. Outside the image the binary needs the same capability, for example `setcap cap_net_raw+ep ./netmgmt`, or it runs as
   root (`docs/ops/install.md:66-67`). The image is the supported shape; the binary is for hosts without Docker.
3. **Configuration by file and environment.** An optional YAML file named by `NETMGMT_CONFIG` (lower-case keys such as
   `http_addr`, `database_url`, `migrate_on_start`; an unknown key is an error) and the `NETMGMT_*` environment, which wins
   over the file (`internal/platform/config/config.go:1-3,35-47,58-61`). A secret can be mounted as a file with
   `NETMGMT_DATABASE_URL_FILE` and `NETMGMT_KEK_FILE` (`config.go:154`, `deploy/prod/compose.yaml:69-70`). Defaults:
   `:8080`, pool 10, statement timeout 60 s, shutdown timeout 30 s, `NETMGMT_MIGRATE_ON_START=true`, metrics on `:9464`
   (`config.go:50-55`). The variables are listed in `.env.example`.
4. **Data.** PostgreSQL keeps its data in the named volume `pgdata` mounted at `/var/lib/postgresql`
   (`deploy/prod/compose.yaml:52,84-85`). The application container holds no data. The vault key (KEK) is a file outside the
   database volume, mounted read-only as a secret with mode 0400 for uid 65532 (`deploy/prod/compose.yaml:69-73`); the server
   refuses a key file that others can read (ADR 0004). The key and the dump are never stored together (`docs/ops/backup.md`).
5. **Shutdown.** The server stops within `NETMGMT_SHUTDOWN_TIMEOUT` (30 s, `cmd/netmgmt/main.go:70,192`); the production
   Compose file gives the container 40 s (`deploy/prod/compose.yaml:61`).

### 2. The develop host

The develop environment runs on the **WSL workstation (Ubuntu on WSL2, reached over SSH)**. A Docker Compose project lives in
`/opt/netmgmt-develop` and holds the application and PostgreSQL 18 with its own volume. It is reached on **port 8080 of the
WSL workstation** until a domain is chosen (deferred by the product owner on 2026-10-22). It never shares a database with
QA or with a developer's local stack. The settings on develop are `NETMGMT_ENV=develop` and
**`NETMGMT_MIGRATE_ON_START=false`**. (`NETMGMT_ENV=develop` is a valid value, `config.go:30`; `docs/ops/install.md:71-72`.)

### 3. Continuous deployment

1. **Mechanism: a self-hosted GitHub Actions runner on the WSL workstation with the label `develop-host`.** The workflow on a
   push to `develop` runs on `runs-on: [self-hosted, develop-host]`. There is no inbound port and no SSH key to manage.
   Secrets live in the GitHub environment `develop`.
2. **Steps** (JOONETM-310): build and push the image, record the image that is currently running, take a `pg_dump`, run the
   explicit step **`netmgmt migrate up`** (`cmd/netmgmt/commands.go:54,168-178`), restart the application, wait for
   `GET /api/v1/health/ready` (`internal/platform/http/http_test.go:35`), and on failure roll back.
3. **Migrations only by the explicit step.** On develop the application does not migrate at start
   (`NETMGMT_MIGRATE_ON_START=false`); the deploy runs `migrate up` itself, after the dump (JOONETM-293 AC9).
4. **Rollback.** The previous image is recorded before the restart; a failed health check restarts it. If the schema changed,
   the database is restored from the dump taken just before, as the production procedure does (`docs/ops/upgrade.md:80-83`).
   Migrations add things only within a minor release (`docs/ops/upgrade.md:82`), so the old image works on the new schema when
   only the application failed.

### 4. Network requirements and the simulated lab

Develop and QA have **no dependency on a real network**. The devices they scan are the simulated lab of JOONETM-519
(`deploy/lab/compose.yaml`), a Compose project named **`netmgmt-lab`** that runs permanently on the develop host. It declares two
Docker networks, **`lab-a` 10.99.0.0/16 and `lab-b` 10.98.0.0/16** (JOONETM-528). The application container is attached to these
networks, declared as external in the develop Compose file, with **`cap_add: [NET_RAW]`**, so it reaches the lab devices
directly: SNMP 161/udp, ICMP, TCP, the vcsim, TrueNAS and DSM fake APIs and the VBoxManage SSH stub. `network_mode: host` is
used only for a production install, never for develop. Verification: from the app container, ICMP to 10.99.1.1 (the simulated
router `sim-vigor3912s`) succeeds, and afterwards `ip neigh` lists 10.99.1.1. Reaching real management networks is a production
concern (JOONETM-508).

### 5. QA isolation

QA runs in a disposable Compose project, **`docker compose -p netmgmt-qa`**, with its own empty database and its own port. It
never touches the shared develop database. It uses the same simulated lab (`netmgmt-lab`). The project is removed after the run.

## Options considered

| Option | Why it was rejected |
|---|---|
| Develop on a dedicated VM on a hypervisor | A second machine to patch, secure and keep online for a product whose infrastructure services already run on the WSL workstation; the Compose project there gives the same Docker environment without it. It can be chosen later because the shape is only a Compose project and a runner. |
| Docker Desktop on the Mac | The infrastructure services of the team run only on the WSL workstation, and a Mac that is mobile and often offline cannot host a permanent develop environment or the permanent lab. |
| Kubernetes | The product is one container and one database run by a small team (ADR 0002). A cluster adds an orchestrator to operate and no capability that Compose does not already give here. |
| SSH from a GitHub-hosted runner to the develop host | It needs an inbound SSH port reachable from the internet and a private key stored as a secret and rotated. A self-hosted runner makes only outbound connections. |
| `NETMGMT_MIGRATE_ON_START=true` on develop | A failed or slow migration would be hidden inside a restart, and the dump would not be guaranteed to precede it. The explicit step makes the order dump, migrate, restart checkable. |
| `network_mode: host` on develop | The container would see the host networks, not the isolated lab; lab devices could not be reached by their simulated addresses and develop would depend on what runs on the host. |
| Develop and QA against real devices | Forbidden by `docs/decisions-v1.md` items 25 and 26; production checks are JOONETM-508. |

## Consequences

- JOONETM-293 has a fixed target: host, path, port, runner label, networks and the order dump, migrate, restart, health check.
- QA results do not depend on the state of the develop database or of a real network.
- The develop host becomes a single point of failure for deploy and lab; losing it stops merges from being verified but does not
  affect production. The runner can run arbitrary workflow code from this public repository, so the workflow must run only
  for pushes to `develop` and not for forks (to be enforced in JOONETM-309 and JOONETM-310).
- The production compose file differs on purpose: it uses a bridge network with published ports and the registry image, not the
  lab networks (`deploy/prod/compose.yaml:58-74`). The ticket text says `network_mode: host` for a production install;
  the file in the repository does not use it. This ADR keeps the ticket wording for the decision and records the difference below.

### State of the repository on 2026-11-29 (measured) and the ticket that closes each gap

| Decision | Repository today | Closes it |
|---|---|---|
| Docker image, non-root, `cap_net_raw+ep`, CI proof | built and tested (`Dockerfile:30`, `ci.yml:60-65`) | already true |
| Image published on a version tag | `release.yml` pushes `ghcr.io/...:<version>` and `:latest` on `v*` tags | already true; the release flow is JOONETM-294 and JOONETM-538 |
| Image on every merge to `develop` | `ci.yml` builds `netmgmt:ci` and does not push it; no deploy workflow exists (`.github/workflows` holds only `ci.yml` and `release.yml`) | JOONETM-310 |
| Single static binary | `make build` runs `go build` without `CGO_ENABLED=0` (`Makefile:102`); only the Dockerfile sets it (`Dockerfile:22`) | no ticket yet; to be raised |
| Configuration by file and `NETMGMT_*` | implemented (`config.go`) | already true |
| `NETMGMT_MIGRATE_ON_START=false` on develop | the default is `true`; no develop Compose file exists | JOONETM-309 and JOONETM-310 |
| Explicit `netmgmt migrate up` | implemented (`commands.go:54,168-178`) | already true |
| `pg_dump` before migrate, recorded previous image, rollback | `docs/ops/backup.md` and `upgrade.md` describe the manual steps; nothing automatic | JOONETM-310 (verified by JOONETM-311) |
| Develop host, `/opt/netmgmt-develop`, port 8080, Compose project | not present in the repository; host state unknown, not measured here | JOONETM-309 |
| Self-hosted runner with label `develop-host`, environment `develop` | no workflow uses it (`grep develop-host` finds only `docs/decisions-v1.md`); runner state unknown | JOONETM-309 |
| Simulated lab `deploy/lab/compose.yaml`, project `netmgmt-lab`, networks `lab-a` and `lab-b` | `deploy/lab/` holds only `.gitkeep` | JOONETM-528 (strategy in JOONETM-519) |
| Sample lab seed | command `netmgmt seed sample-lab` exists (`commands.go:59`); `deploy/lab/sample-seed.yaml` not present | JOONETM-588 (in progress) |
| QA project `netmgmt-qa` | no such file or script; `grep netmgmt-qa` finds only `docs/decisions-v1.md` | no ticket yet; to be raised (the QA verification of the deploy is JOONETM-311) |
| ICMP to 10.99.1.1 verified from the app container | lab not built | JOONETM-528 and JOONETM-311 |
| Production install shape | `deploy/prod/compose.yaml` uses a bridge network, `cap_add: [NET_RAW]` and published ports 8080 and 9464; it does not use `network_mode: host` | JOONETM-508 decides the production network mode |
