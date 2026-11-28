# ADR 0001: One Go binary, module boundaries, concurrency and the job queue

- Status: accepted (decision authority delegated per JOONETM-287 AC4)
- Ticket: JOONETM-295, part of JOONETM-289
- Date: 2026-11-29

## Context

Network Management is installed and run by a small team. The product promise (`docs/prd-v1.md`) is one binary or one container with
one PostgreSQL database (ADR 0002). The backend must poll hundreds of devices, scan networks, sync hypervisors and keep a UI live,
so it has background work of its own: jobs, schedules, status checks and events. The question of this ADR is how that backend is
structured so that it stays one simple deployable, how its parts are kept from tangling, and how the background work runs
inside it. `docs/research/takeover-vs-rewrite.md` records why this is a new Go code base.

## Decision

1. **One binary, modules inside it, workers as goroutines.** `cmd/netmgmt` is the only program. The code is a modular monolith under
   `internal/`: the business modules (identity, audit, catalog, inventory, vault, discovery, status, hypervisor, topology, settings and
   the modules of the later epics) and the platform packages of `docs/CONVENTIONS.md` section 1 (`config`, `db`, `http`, `log`, `jobs`,
   `events`, `secret`, `crypto`, ...). Long-running workers are goroutines started and stopped by the process. There is no external
   queue, no second service and no second data store.
2. **Module boundaries are a matrix, checked by depguard in CI.**
   - A module imports another module only where the matrix below allows it. `internal/platform/...` and `internal/version` (a leaf that
     holds the build identity) may be imported by everyone. A platform package imports no module, except `internal/platform/apptest`,
     which is test support. Test files are not checked.
   - The matrix is the import graph measured on 2026-11-29: 36 edges, no cycle. It is the rule set today, so **no new edge can be
     added without editing the matrix in a pull request**. It is meant to shrink (see the gaps).

   | Module | May import |
   |---|---|
   | `audit`, `webui` | none |
   | `identity` | `audit` |
   | `auditapi`, `catalog`, `inventory`, `jobsapi`, `obs`, `onboarding`, `settings`, `topology` | `audit`, `identity` |
   | `status` | `audit`, `identity`, `settings` |
   | `vault` | `audit`, `identity`, `status` |
   | `hypervisor` | `audit`, `identity`, `inventory`, `status` |
   | `discovery` | `audit`, `identity`, `inventory`, `settings`, `status` |
   | `live` | `identity`, `status` |
   | `seed` | `identity`, `inventory` |

   - The tool is the `depguard` linter of golangci-lint v2 (pinned, v2.15.0 was used), configured in `.golangci.yml` by JOONETM-307.
     `go-arch-lint` was not chosen: depguard is part of golangci-lint, which JOONETM-307 adds to the CI for the other linters (errcheck, gosec, revive), so it adds no tool.
   - The exact rule set is generated from the matrix: one rule per module, `files: ["**/internal/<module>/**", "!$test"]`, and a `deny`
     entry `{pkg: github.com/jooservices/network-management/internal/<other>, desc: "<module> may not import module <other>"}` for
     every module that is neither itself nor in its row of the matrix. The platform rule is
     `files: ["**/internal/platform/**", "!**/internal/platform/apptest/**", "!$test"]` and denies every module. The generated
     file has 18 rules and 314 lines.
   - **Validated** (golangci-lint v2.15.0): the whole repository passes with 0 issues; an added import of `vault` in `topology` is reported
     ("topology may not import module vault"), and so is an import of `audit` in `internal/platform/db`.
   - **There is no separate public interface package per module.** The exported identifiers of a module package are its public
     interface. A consumer that needs only a part declares the small interface it needs (the Go idiom), and the concrete type of the
     owner satisfies it. The shared packages are `audit` and, once JOONETM-324 creates it, `identity/authz`.
   - **No cross-module database access.** A module writes only its own tables. It reads another module's table only through an
     exported read function or interface of the owner. SQL strings cannot be checked by depguard, so the check is a script:
     `git grep -lE "(FROM|JOIN|INTO|UPDATE|DELETE FROM) +(nodes|interfaces|node_ips|node_services|zones|locations|subnets|links|node_types|saved_views)\b" -- 'internal/*.go' ':!internal/inventory/**' ':!**/*_test.go' | wc -l`
     lists the files outside `inventory` that touch the tables of `inventory`. It prints 18 today, which is the baseline: the number may
     only go down. The ownership table of the other modules is added to the script when their tables are touched from outside.
3. **Concurrency model.**
   - Every long-running piece takes a `context` and stops when it is cancelled. The process context is cancelled by SIGINT or SIGTERM
     (`cmd/netmgmt/main.go`).
   - Work is bounded by a pool per kind of work, never by one goroutine per item without a limit: the job runner has a pool of workers
     (`Options.Concurrency`, default 4, `internal/platform/jobs/jobs.go:58-65`), the status engine a semaphore of `Workers`
     (`internal/status/engine.go:231-240`), and a discovery scan limits itself per target (`MaxConcurrent`, default 64, at most 256, and
     `PacketsPerSecond`, default 200, `internal/discovery/targets.go:123-127,260`) and globally (`internal/discovery/service.go`, `waitSend`).
     The job runner will also bound each job kind separately (JOONETM-636, `KindOptions.Concurrency`).
   - Back-pressure: durable work waits in the job queue, which is the buffer; the event bus has a bounded buffer per subscriber and
     drops the oldest event of a slow one (item 5).
   - Job state is in PostgreSQL (table `jobs`, `migrations/00002_jobs.sql`), so a restart keeps queued work and a job whose worker died
     goes back to the queue when its lease expires (`internal/platform/jobs/jobs.go:256-273`). Handlers must be safe to run twice.
   - Shutdown: the HTTP server stops accepting and waits up to `shutdown_timeout` (30 s) for running requests; the job runner stops
     claiming and waits up to the same time for running jobs, then cancels them (`jobs.go:129-150`). **Decision for the rest:** `cmd/netmgmt`
     starts every long-running worker under one supervisor that waits for all of them within `shutdown_timeout` after the cancel, and a
     worker that stops with an error before shutdown makes the process exit with a non-zero code, so the container restarts it.
4. **Job queue: an own runner on PostgreSQL, not River.** The runner lives in `internal/platform/jobs` and claims with
   `SELECT ... FOR UPDATE SKIP LOCKED` (`jobs.go:170-181`), with leases, a heartbeat, retries, dead-letter, progress, cancellation and
   priority, and it enqueues in the caller's transaction. Reasons:
   - **Durable schedules and progress are requirements** (JOONETM-524, the Settings > Jobs page). River's periodic jobs are kept in
     memory by the elected leader: "the schedule resets across restarts or elections" and jobs "will sometimes be skipped"; durable
     periodic jobs are a paid Pro feature (riverqueue.com/docs/periodic-jobs, read on 2026-11-29). The pages read do not describe progress
     reporting. Our `schedules` table and `progress_pct` already do both.
   - **One migration history.** River creates its own tables (`river_job`, `river_leader`, `river_migration`, `river_queue`) with its own
     migration tool; its migrations "cannot be executed within a single transaction", it advises pinning its target version when it is
     paired with goose, and a down migration deletes the data of its tables (riverqueue.com/docs/migrations). That is a second schema
     history beside goose and ADR 0002, and it weakens the rule that the previous release must keep working on the new schema.
   - **It is built and tested.** The package has 11 tests (leases, retries, cancel, graceful shutdown, panic, exactly-once across workers,
     two schedulers firing once) and runs in the binary today. River would still need an adapter for our job and schedule tables.
   - **Typed work.** River wants a generic args struct and worker type per kind (riverqueue.com/docs/work-functions); our handlers are plain
     functions registered by kind name, which is enough for the small set of kinds of version 1.
   - The licence of River is MPL-2.0 (GitHub API, 2026-11-29), not MIT as the ticket text says. It is usable, but it is a file-level
     copyleft licence that we would have to track; this is a minor reason.
   - What River would give for free and that we build instead: unique jobs, per-queue limits, a rescuer, a retry policy hook. The first
     two are JOONETM-636. The decision is reviewed if the remaining list of JOONETM-636 grows beyond what one runner of this size
     can carry.
5. **Events: in-process, after commit, bounded.** `internal/platform/events` is a bus inside the process. Producers collect events in a
   `Collector` during a transaction and `Flush` them only after the commit (`Discard` on rollback). Each subscriber has a bounded buffer;
   when it is full the oldest event is dropped and counted, so a slow subscriber never blocks a publisher
   (`internal/platform/events/events.go:75-100`). PostgreSQL `LISTEN/NOTIFY` is used only if a second instance of the app is ever run;
   in version 1 there is one instance, because the bus, the WebSocket hub and the status engine live in the process.

## Options considered

| Option | Why it was rejected |
|---|---|
| Microservices (identity, discovery, status, ... as separate services) | The product is installed by a small team as one binary. Services add network calls, deployment units, versioned contracts and a message layer for no scaling need: the target is 2,000 nodes and 10,000 VMs on one host (`docs/prd-v1.md`). Module boundaries checked in CI give the separation at no operating cost. |
| A Laravel (PHP) back end with a Go poller (hybrid) | Two runtimes and two data stores to install and operate, against the PostgreSQL-only and one-binary requirements; the old code is not reused (`docs/research/takeover-vs-rewrite.md`). |
| An external queue: NATS, Redis, RabbitMQ | A second stateful service to install, secure and back up. Durable work already needs PostgreSQL for its state, and ADR 0002 rejects Redis. |
| River as the job queue | See Decision 4. |
| `go-arch-lint` instead of depguard | A separate tool and config file; depguard comes with the golangci-lint run that JOONETM-307 adds to the CI and was validated on this repository. |
| One Go module per business module (a workspace) | Separate versioning and build units with no second consumer; it would force the public interface packages the code does not need today and slow every cross-module change. |

## Consequences

- One artefact to build, ship and run. The cost is that one bug in a module can stop the process; `Recoverer` turns a panic in a
  request into a 500 and the runner turns a panic in a job into a failed job, but only the job handlers, the HTTP requests and the discovery pipeline recover from a panic; the status engine, the
  scheduler, the hub and the hypervisor loop do not (see the gaps).
- Boundaries cost a matrix to maintain. A new dependency between modules is a visible edit in a pull request, which is the intent.
- Version 1 runs as one instance. Running two needs `LISTEN/NOTIFY` for the bus and the hub; the job queue and the scheduler already
  tolerate two instances (test `TestSchedulersOnTwoInstancesFireOnce`).
- The job runner is ours to complete: JOONETM-636 lists what is missing (see the table).

### State of the repository on 2026-11-29 (measured) and the ticket that closes each gap

| Decision | Repository today | Closes it |
|---|---|---|
| Boundaries checked by depguard in CI | The rule set is validated by a local run, but there is no `.golangci.yml` and no lint job: `.github/workflows/ci.yml` has no golangci-lint step | JOONETM-307 |
| The matrix shrinks over time | 14 of the 16 other modules import the `identity` package instead of `identity/authz`; `vault` and `discovery` import `status` for its prober types, `live` and `hypervisor` for its event types; `discovery` and `hypervisor` import `inventory` | `identity/authz`: JOONETM-324; the other edges: no ticket yet; to be raised, each as a consumer-owned interface |
| Platform imports no module | `internal/platform/apptest` imports `identity` (test support, exempt in the rule); `internal/platform/http/health.go` imports `internal/version`, which is a leaf and exempt | already true under the rule |
| A module writes only its own tables | 3 files write the tables of `inventory` from outside: `internal/discovery/merge.go` (node IPs, interfaces, services, node rows), `internal/status/engine.go` and `internal/topology/layouts.go`; 15 more files only read them (18 files in total, the baseline of the check) | the script check: no ticket yet; to be raised with the exported read and write functions of `inventory` |
| Module set of the conventions | The code has `jobsapi`, `auditapi`, `onboarding`, `live`, `obs`, `seed`, `webui` besides the modules of the conventions, and no `metrics` module yet; the WebSocket hub is `internal/live`, not `internal/platform/ws` | JOONETM-441 (hub), JOONETM-467 and 461 (metrics) |
| Own runner: per-kind concurrency, unique key, `interrupted` state | `Options.Concurrency` is one global pool (default 4); there is no unique key; the states are queued, running, succeeded, failed, dead, cancelled; the lease is 30 s and the back-off grows with the square of the attempt; schedules repeat by `every_secs` only, no cron | JOONETM-636 (runner), JOONETM-524 (schedules, In Progress) |
| A running job cannot be overwritten by a worker that lost its lease | `finish` updates the job by id only (`jobs.go:232-246`), so a worker whose lease expired and whose job was re-queued can still write its result over the new attempt | JOONETM-636 (fencing by lease owner): no explicit item yet; to be added to its acceptance criteria |
| Workers supervised, shutdown waits for all of them | `serve()` starts the job runner, scheduler, status engine, hub, discovery and hypervisor loops with `go` and no wait group (`cmd/netmgmt/main.go:72-77,107-111,178-179`); a stopped runner is only logged; the process does not wait for the others after the HTTP server has stopped; the status engine, scheduler, hub and hypervisor loops have no `recover` | no ticket yet; to be raised |
| Typed events | `events.Event` has a string type and a payload of type `any` | JOONETM-628 |
| Job queue decision input to JOONETM-636 | Decided here: own runner | JOONETM-636 |
