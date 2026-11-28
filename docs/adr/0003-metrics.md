# ADR 0003: Metrics go to a Prometheus-compatible store through remote-write

- Status: accepted (decision authority delegated per JOONETM-287 AC4)
- Ticket: JOONETM-297, part of JOONETM-289
- Date: 2026-11-29

## Context

Phase 3 (JOONETM-282) lets a user see interface traffic, errors, CPU, memory, disk and uptime of each device, refreshed every
60 seconds, in the node panel and in Grafana. The product rules are: PostgreSQL is the only store for everything else (ADR 0002),
the application ships as one binary (ADR 0001), and the application builds no time-series database of its own
(`docs/prd-v1.md:93`). The PRD records the choice as Prometheus with Grafana, OpenObserve as the fallback, and a sink that uses
the Prometheus remote-write protocol (`docs/prd-v1.md:124-125`).

Size to plan for (JOONETM-461 AC5): 2,000 nodes with 50 interfaces each at 60 s is 1,000,000 samples per minute, which is about
16,700 samples per second and, with one series per sample per minute, about 1,000,000 active series. The 10,000 VMs of the target
(JOONETM-463) come on top; their series count is not set by any ticket yet.

What exists today (measured on the `develop` branch, commit 70946ca):

- **The application exposes its own metrics**: `internal/obs` builds a Prometheus registry with Go and process collectors, two HTTP
  instruments and a database collector (`internal/obs/obs.go:26-39,94-100`). They are served at `/metrics` on a separate internal
  listener, default `:9464`, off when `NETMGMT_METRICS_ADDR` is empty (`internal/obs/obs.go:73-92`,
  `internal/platform/config/config.go:32,54,129-130`, started at `cmd/netmgmt/main.go:97-102`). Series names start with `nm_`
  (`nm_http_requests_total`, `nm_nodes`, `nm_jobs`, `nm_checker_lag_seconds`, `nm_db_connections`, `nm_db_size_bytes`).
- **The Prometheus client library is a direct dependency** (`github.com/prometheus/client_golang v1.25.0`, `go.mod:14`). No SNMP
  library, no snappy library and no `prompb` package is in `go.mod`, and `internal/metrics` and `internal/platform/snmp` do not
  exist (`ls` of both fails).
- **`NETMGMT_PROMETHEUS_URL` is read and stored but used by nothing**: the field `PrometheusURL` is set at
  `internal/platform/config/config.go:29,44,85,133`, and a search of the Go code finds no other use.
- **PostgreSQL holds the checker's own results, not device metrics**: `check_results` (one row per ICMP, TCP or SNMP check:
  `ok`, `latency_ms`, `reason`), `status_events` (one row per period in a displayed state) and `node_status` (current state)
  (`migrations/00010_status.sql`). `internal/status` writes them (`internal/status/engine.go:299,326-329`) and purges them by
  the settings `retention.check_results_days` (30) and `retention.status_events_days` (365) (`internal/status/engine.go:424-427`,
  `internal/settings/registry.go:74-75`). The existing "Metrics" page reads only these tables: ping latency, loss and a 24 h
  sparkline per node (`internal/status/overview.go:16-30,42`).
- **Nothing collects device metrics yet.** `status` knows the check kind `snmp` but only as a reachability probe
  (`internal/status/state/state.go:34`, `internal/status/api.go:304`). The poller is JOONETM-461 (sub-task JOONETM-467), the
  hypervisor metrics are JOONETM-463 (JOONETM-473); the hypervisor connector has only a `Metrics bool` capability flag
  (`internal/hypervisor/connector.go:60`).
- **The local stack already has the receiver**: `deploy/compose/dev.yml:20-25` runs `prom/prometheus:v3.5.0` with
  `--web.enable-remote-write-receiver` and `--storage.tsdb.retention.time=15d`, and `:26-36` runs Grafana 12.1.0 with a provisioned
  Prometheus datasource (`deploy/compose/grafana/provisioning/datasources/prometheus.yml`). The scrape job reads the app at
  `host.docker.internal:9464` every 30 s (`deploy/compose/prometheus.yml:2-8`). The dashboards folder is empty
  (`deploy/compose/grafana/dashboards/.gitkeep`).
- **The production compose file has no metrics store**: only `postgres` and `netmgmt`, which sets `NETMGMT_METRICS_ADDR: ":9464"`
  (`deploy/prod/compose.yaml:4-28`); the install guide lists port 9464 as internal only (`docs/ops/install.md:49`).
- **The settings registry already carries `retention.metrics_days`** (default 90, range 7..1095, text "Metric samples older than
  this are rolled up and removed", `internal/settings/registry.go:76`). No code reads it. No `integrations.*` setting exists
  (a search of `internal/` finds none).

## Decision

1. **The application never stores a metric sample in PostgreSQL and builds no time-series store.** It writes samples with the
   Prometheus remote-write protocol and reads them with the Prometheus HTTP query API (`/api/v1/query`, `/api/v1/query_range`).
   The target is a configuration value, so changing it needs no code change.
2. **Default target: Prometheus with Grafana.** Develop and local development use the containers of
   `deploy/compose/dev.yml` (JOONETM-306, JOONETM-468). Prometheus runs with `--web.enable-remote-write-receiver`, which is off by
   default (flag description on the Prometheus command-line page). **VictoriaMetrics and OpenObserve are the documented
   alternatives** for a target that speaks remote-write; OpenObserve is the fallback decided in the PRD. The production target is
   a value set at deploy time (JOONETM-508); no address is written in this ADR.
3. **Configuration.** One base address for the store plus two derived paths is not enough, because OpenObserve's write path is
   `/api/<org>/prometheus/api/v1/write` while Prometheus and VictoriaMetrics use `/api/v1/write`. So the write URL and the query
   URL are two separate settings, as JOONETM-467 AC3 and JOONETM-468 AC2 already assume (`integrations.prometheus_write_url`,
   `integrations.prometheus_query_url`). `NETMGMT_PROMETHEUS_URL` stays the bootstrap value for the query base URL until those
   settings exist; the compose files and the code must use one spelling (see the contradictions list in the pull request).
4. **Writer.** One component of the binary writes: the metric poller of JOONETM-467, plus the hypervisor connectors of
   JOONETM-473 through the same `Sink` interface. The remote-write sink follows the Prometheus remote-write 1.0 specification:
   Protobuf 3 body, Snappy block format, `Content-Encoding: snappy`, `X-Prometheus-Remote-Write-Version: 0.1.0`, samples of one
   series in timestamp order, retry with backoff on HTTP 5xx and on 429, no retry on other 4xx
   (<https://prometheus.io/docs/specs/prw/remote_write_spec/>, read 2026-11-29). The bounded buffer (500,000 samples, oldest
   dropped and counted in `netmgmt_sink_dropped_total`) is fixed by JOONETM-461 AC4.
5. **Readers.** The node panel and the overview page read through the application's own query proxy with templated PromQL only,
   never PromQL typed by a browser (JOONETM-474 AC5, JOONETM-536). Grafana reads the same store through its provisioned
   datasource (JOONETM-465, JOONETM-476).
6. **What stays in PostgreSQL.** The checker's `check_results`, `status_events` and `node_status` stay: they decide the displayed
   state and the audit of state changes, and they are small relative to metrics (one row per check, ADR 0002). What goes to the
   metrics store: everything the SNMP poller and the hypervisor connectors measure over time (traffic counters, errors, CPU,
   memory, disk, uptime, temperatures) and the application's own `/metrics` series.
7. **Naming and label rules (cardinality).**
   - Metric names: `netmgmt_<source>_<name>_<unit>`, counters end with `_total` (JOONETM-461 AC7).
   - **Label names are lower case letters, digits and underscores.** The spike (decision 9) showed that OpenObserve, the documented
     fallback, folds label names to lower case: the label `ifName` that was written comes back as `ifname`, so a query or a Grafana
     panel that uses the original case matches on Prometheus and finds nothing on OpenObserve. A name that is already lower case
     is the same on every store, which is what decision 1 needs. This ADR therefore amends JOONETM-461 AC3: the interface labels
     are `if_name` and `if_alias`, not `ifName` and `ifAlias`.
   - Allowed labels: `node_id`, `node_name`, `zone`, `vendor`, `model`, `if_name`, `if_alias` (JOONETM-461 AC3 as amended above);
     `host_node_id` is added for VM series (JOONETM-463 AC4). No IP address, no MAC address and no free text label. `if_alias` is
     the only operator-typed value; it is kept because the label set is already fixed by JOONETM-461, and it is truncated by the
     sink to 64 characters (this limit is new in this ADR).
   - Limit of series per node: **500** for an SNMP device. This is the budget of JOONETM-461 AC5 divided by 2,000 nodes
     (1,000,000 / 2,000); 50 interfaces with 10 series each fills it. A VM series budget is **not set by any ticket**; this ADR
     proposes 20 series per VM (CPU, memory, disk, network) which gives 200,000 for 10,000 VMs. The cardinality guard of
     JOONETM-467 AC5 rejects a label outside the list and a node above its limit, and counts the rejections.
   - The label `interface` in the text of JOONETM-282 is superseded by `if_name` and `if_alias`.
8. **Retention.** The store's retention is the store's own setting: `--storage.tsdb.retention.time` on Prometheus (default 15 days
   when no flag is set; the develop compose sets 15 d, JOONETM-468 AC1 asks for 90 d). The application does not delete or roll up
   samples, so the setting `retention.metrics_days` (text "rolled up and removed") describes behaviour the application does not
   have; it must either be removed or changed to a read-only note that points to the store.
9. **Spike, run on 2026-11-29.** The program `tools/spikes/remotewrite/` builds a remote-write request by hand (Protobuf, Snappy block
   format, headers of the specification), sends one series of 8 labels with one sample, then reads it back with
   `/api/v1/query` until the value appears. It is not part of the binary. It ran against two containers on the development
   machine: `prom/prometheus:v3.5.0` with `--web.enable-remote-write-receiver`, and `openobserve/openobserve:latest`, which was
   v1.2.0 (write path `/api/default/prometheus/api/v1/write`, basic authentication). Five runs each, request body 170 bytes:

   | Target | Write status | Write took | Readable after the write was acknowledged | Query API |
   |---|---|---|---|---|
   | Prometheus 3.5.0 | 204 | 1 to 3 ms | 2 to 10 ms, at the first poll | `query` and `query_range` answer |
   | OpenObserve 1.2.0 | 200 | 3 to 64 ms (the first call 64 ms, the others 3 to 7 ms) | 14 to 406 ms, at the first poll (the first run 406 ms, the others 14 to 18 ms) | `query` and `query_range` answer, at `/api/default/prometheus` |

   What the spike showed besides the times:
   - Both targets accept the same request and answer the same PromQL calls, so decision 1 holds for them. This settles the point
     that the documentation pages did not state: OpenObserve has a Prometheus-compatible read side.
   - **OpenObserve lowercases label names** (`ifAlias` and `ifName` came back as `ifalias` and `ifname`; Prometheus kept them).
     This is the reason of the naming rule in decision 7.
   - OpenObserve v1.2.0 exits at start-up with a root password that is not strong ("8-128 characters and contain at least one
     lowercase letter, one uppercase letter, one digit, and one special character"); a deployment must set one.
   - One sample of `docker stats` after the runs: Prometheus about 96 MiB of memory, OpenObserve about 364 MiB, both idle with one
     series. This is not a measurement of the target load.
   - **Limits of the spike:** one series, one sample, local containers, no authentication on Prometheus. It is not a benchmark and
     says nothing about 17,000 samples per second; that load must be measured with the real poller (JOONETM-467).

## Options considered

| Option | Why it was rejected (or kept) |
|---|---|
| **Prometheus with Grafana, remote-write receiver (chosen)** | Apache-2.0. Already in the local stack and in the PRD. The write protocol is an open specification; the query API is the one Grafana's Prometheus datasource speaks. Stated limit: local storage is one node, "not clustered or replicated" (<https://prometheus.io/docs/prometheus/latest/storage/>, read 2026-11-29). At the target (about 17,000 samples per second) the page's own formula `retention_time_seconds * ingested_samples_per_second * bytes_per_sample` with its figure of 1-2 bytes per sample gives about 130 to 260 GB for 90 days (calculation by the author of this ADR from those inputs; not a measurement). One node is acceptable for a small team and a single organisation. |
| VictoriaMetrics (single node) | Accepts Prometheus remote-write at `/api/v1/write` and serves `/api/v1/query_range`, Apache-2.0 (its documentation says it uses "up to 7x less RAM" and "up to 7x less storage" than Prometheus, <https://docs.victoriametrics.com/victoriametrics/single-server-victoriametrics/>, read 2026-11-29; this is the vendor's claim and is not measured here). Not the default because the PRD, the compose stack and the Grafana provisioning already use Prometheus and nothing in the product needs its savings at 1,000,000 series on one host. It stays a valid target by configuration, which is the point of decision 1. |
| OpenObserve (fallback) | AGPL-3.0 (GitHub API licence field, 2026-11-29), a copyleft licence for a product that may be redistributed. Remote-write is documented at `/api/<org>/prometheus/api/v1/write` with basic authentication (<https://openobserve.ai/docs/ingestion/metrics/prometheus/>, read 2026-11-29). The documentation pages I read do not state a Prometheus-compatible query API or minimum resources (the environment-variable page refers to a capacity-planning page that was not read); **the spike showed that v1.2.0 answers `/api/v1/query` and `/api/v1/query_range`** and idles at about 364 MiB against about 96 MiB for Prometheus (one sample, no load). It folds label names to lower case (decision 7). Its default retention is 3650 days (`ZO_COMPACT_DATA_RETENTION_DAYS`, <https://openobserve.ai/docs/environment-variables/>, read 2026-11-29), so a deployment must set it. Kept as the documented fallback by the PRD; its behaviour at the target load is not measured. |
| TimescaleDB or plain PostgreSQL tables | Would put 1,000,000 samples per minute (about 1.44 billion rows a day) into the database that holds the inventory, the vault ciphertext and the audit log, and would make the application write its own time-series engine (rollups, downsampling, a query language for Grafana). That contradicts the PRD rule and ADR 0002 (which already rejects TimescaleDB). The GitHub API reports no single SPDX licence for TimescaleDB (`NOASSERTION`). |
| InfluxDB | Apache-2.0 on GitHub (API, 2026-11-29), but its write and query protocols are its own, so the sink and the query proxy would be written for it and the PromQL-based panels, Grafana provisioning and the `Sink` interface would lose the common protocol. Remote-write support of InfluxDB was **not verified** on the pages I read, so no claim is made about it. |
| An embedded store inside the binary | Forbidden by the PRD (`docs/prd-v1.md:93`) and by ticket JOONETM-297. It would also tie metric durability and disk growth to the application process and lose Grafana's datasource. |

## Consequences

- The application writes and reads one protocol, so the metrics store can be exchanged by two settings. The spike proved the write
  path and the read side of Prometheus 3.5.0 and OpenObserve 1.2.0 for one series; a target other than these two, or any target at
  the full load, is still to be measured.
- A metrics outage never stops polling or the checker: the sink buffers 500,000 samples (about half a minute of the whole target
  load) and then drops the oldest and counts them. A longer outage loses data; disk spill is not built in v1 (JOONETM-467 AC3).
- Two sets of numbers coexist: PostgreSQL ping history and Prometheus device metrics. The "Metrics" page of the application
  must say which source feeds each column (JOONETM-464 AC7 already lists a source column).
- Production needs a metrics store that the production compose file does not yet contain; its address is a deploy-time value
  (JOONETM-508).
- Grafana is AGPL-3.0 (GitHub API, 2026-11-29). The product runs it as a separate container and does not link it, but a
  redistribution decision belongs to the release tickets.

### State of the repository on 2026-11-29 (measured) and the ticket that closes each gap

| Decision | Repository today | Closes it |
|---|---|---|
| Remote-write receiver in the local stack | present: `deploy/compose/dev.yml:22` | already true |
| Prometheus and Grafana containers on the develop host and in the QA project, with the app scrape job `netmgmt-app` every 15 s | the local file scrapes every 30 s at `host.docker.internal:9464`; no develop-host file is in this repository | JOONETM-468, JOONETM-309 |
| Retention 90 days, volume, not exposed outside compose | local file: 15 d and port `127.0.0.1:59090` published (`deploy/compose/dev.yml:22-25`) | JOONETM-468 |
| Sink writing remote-write with buffer and retries | absent: no `internal/metrics`, no snappy or `prompb` dependency in `go.mod` | JOONETM-467 |
| SNMP client and poller | absent: no `internal/platform/snmp`, no SNMP library | JOONETM-406 (client), JOONETM-467 (poller) |
| Hypervisor and VM metrics | only a `Metrics bool` flag (`internal/hypervisor/connector.go:60`) | JOONETM-473 |
| Query proxy with templated PromQL | absent; the `/metrics/overview` endpoint reads PostgreSQL (`internal/status/overview.go:42`) | JOONETM-474, JOONETM-536 |
| Settings `integrations.prometheus_write_url` and `integrations.prometheus_query_url` | absent; only the environment variable `NETMGMT_PROMETHEUS_URL`, read and unused (`internal/platform/config/config.go:29`) | JOONETM-467, JOONETM-520, JOONETM-529 (one spelling to be fixed first: no ticket yet) |
| Label set, naming rules and the cardinality guard | absent in code; the application's own series use the prefix `nm_` (`internal/obs/obs.go:31-32,95-99`), not `netmgmt_` | JOONETM-467 AC5 for the poller; renaming or keeping the `nm_` series: no ticket yet (JOONETM-466/477 own `/metrics`) |
| `retention.metrics_days` matches the store | registry text says samples are rolled up and removed by the application (`internal/settings/registry.go:76`); nothing does that | no ticket yet; to be raised |
| Grafana dashboards and auth proxy | datasource provisioned; dashboards folder empty | JOONETM-465, JOONETM-476, JOONETM-567 |
| Production metrics store | none in `deploy/prod/compose.yaml`; port 9464 documented internal only | JOONETM-508 (deploy-time value), install guide update: no ticket yet |
| Spike `tools/spikes/remotewrite/` (latency and success against Prometheus and OpenObserve) | present with tests; results in decision 9 | already true |
| Label names `if_name` and `if_alias` (lower case) instead of `ifName` and `ifAlias` | the text of JOONETM-461 AC3 and JOONETM-467 AC5 still names `ifName` and `ifAlias`; no code exists yet | amend the text of JOONETM-461 and JOONETM-467 before JOONETM-467 starts: no ticket yet |
| VM series budget (proposed 20 per VM) | not set | no ticket yet; JOONETM-463 or JOONETM-467 |
