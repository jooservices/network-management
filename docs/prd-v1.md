# Product requirements: Network Management version 1 (PRD v1)

- Status: final. The Product Owner delegated every product and technical decision to the lead on 2026-10-23 (JOONETM-287 AC4); no
  further sign-off is needed. A later change of scope is a new decision recorded in JOONETM-287.
- Backlog: [project = JOONETM AND labels = v1-rewrite](https://jooservices.atlassian.net/issues/?jql=project%20%3D%20JOONETM%20AND%20labels%20%3D%20v1-rewrite)
- Compiled from: the epics and the acceptance criteria of that backlog, and `docs/decisions-v1.md`.
- Related: `docs/research/takeover-vs-rewrite.md`, `docs/CONVENTIONS.md`, `docs/adr/`.

## 1. Vision

Network Management helps a small team see and understand its own network. It finds the devices, keeps one inventory of devices and
virtual machines, stores the passwords for them in an encrypted vault, draws the topology, and shows whether each device is up. It
only reads from devices; it never changes them.

The main promise of version 1: a person types an IP address or a network range, and the app finds the devices, reads them, and fills
in vendor, series, model, operating system and version by itself, with a confidence score. Nobody types device data by hand when it
can be picked from the catalog or discovered.

The product is built so that it can later be sold: production-grade security from the first day, one binary or one container to
install, measured performance, and installation and operation documents.

## 2. Users

Version 1 is used by one organisation. There are three roles; the permission names and the exact matrix are in JOONETM-314.

| Persona | What they do | What the role allows |
|---|---|---|
| **Owner** | Installs the app, creates the organisation, manages users, connections to hypervisors, settings and the vault key, accepts the production install | Everything. |
| **Operator** | Works with the network every day: adds and edits devices, runs discovery and reviews its results, keeps credentials, edits the topology | Inventory, catalog entries, discovery, credentials (without revealing a secret unless the Owner gave a scoped reveal grant), topology edits, metrics, own API tokens, the audit log. Not users, node types, hypervisor connections or organisation settings. |
| **Viewer** | Looks at status, inventory, topology and metrics | Read only: catalog, inventory, discovery results, topology, metrics. Sees the names of credentials only, never their details. |

Sign-in is a password plus a TOTP code, mandatory for Owner and Operator. A role can be limited to a scope: a zone, a tag or a
single node. Automation uses scoped, expiring API tokens.

## 3. Scope of version 1

Each row is an epic of the backlog. "Done when" is the check that the epic is finished.

| Epic | What the user gets | Done when |
|---|---|---|
| JOONETM-273 Phase 0: product decisions, prototype and architecture | One clickable prototype of every screen, this PRD, the binding decisions and the architecture records, all in the repository | The documents and the prototype are merged and every Phase 1 story is ready to start |
| JOONETM-274 Phase 0: repository, CI and auto-deploy to develop | Git Flow enforced by CI, a deploy on every merge into `develop`, the release flow, the shared UI components and platform services (job queue, scheduler, event bus, retention), the simulated device lab | A trivial change merged into `develop` is live on the develop environment within 10 minutes and a broken build rolls back by itself |
| JOONETM-275 Phase 1: identity, access control and audit | First-run setup, sign-in with TOTP, three roles with scoped permissions, user and token management, an append-only audit log | The Owner installs the app, signs in with TOTP, invites an Operator and a Viewer, sees their actions in the audit log, and a Viewer cannot call any write API |
| JOONETM-276 Phase 1: device catalog | Vendor, series, model and platform picked from a versioned catalog pack (open data plus curated entries) that updates without overwriting local entries | Typing "3912" finds the DrayTek Vigor 3912S, and every device of the sample lab can be described with catalog entries only |
| JOONETM-277 Phase 1: inventory of devices and VMs | Nodes (devices and VMs) with interfaces, services, tags, zones and locations, a list for 2,000 nodes with search, a detail page, add by catalog selection, CSV/JSON import | The sample lab inventory is in the develop environment, searchable, with hosts and VMs linked |
| JOONETM-278 Phase 1: credential vault | Credentials of devices and services encrypted at rest, used by the back end by itself, shown only after a reason and a TOTP re-check, with rotation of the keys | A database dump alone reveals no secret, and discovery can use a stored profile |
| JOONETM-279 Phase 2: auto-discovery and identification | Scan targets and a scheduler, host discovery, SNMP collection (versions 1, 2c and 3), a fingerprint rule engine, a review queue for low confidence and a list of unrecognized devices where one answer teaches a rule | A scan finds every device of the sample lab and identifies the main ones with confidence 90 or more; host discovery of a /24 takes under 30 seconds and a full scan under 3 minutes |
| JOONETM-280 Phase 2: status and live updates | Online, degraded, offline, unknown and maintenance states with flap protection, history and uptime, live updates to the browser, a home dashboard | A device that goes down turns red in the UI in under 5 seconds after the checker detects it, and the history shows when it went down and came back |
| JOONETM-281 Phase 3: VM sync from hypervisors | VMs read from VMware ESXi, TrueNAS, Synology and VirtualBox, created, updated and marked missing or gone, never deleted | A VM created on a hypervisor appears under its host after the next sync, with its power state |
| JOONETM-282 Phase 3: metrics | Interface traffic, CPU, memory, disk and uptime per device from SNMP, sent to Prometheus (or OpenObserve) and shown in a node panel and in Grafana | The key numbers of the sample lab devices are visible in the node panel and in Grafana, refreshed every 60 seconds |
| JOONETM-283 Phase 3: topology | A map drawn from what discovery reads (LLDP/CDP, switch MAC tables, ARP, hypervisor relations) with manual overrides that survive the next scan, a physical and a logical view | After a discovery run the map shows router, switch, NAS, hosts and VMs connected, coloured by live status, without drawing anything |
| JOONETM-284 Phase 4: hardening and v1.0.0 | Performance tests against section 5, a security review, end-to-end tests, installation and operation documents, the v1.0.0 release | The release checks of JOONETM-502 pass on the simulated lab and v1.0.0 is tagged on `main` |

### Boundaries that hold for the whole of version 1

- **Read-only.** The app never writes to network equipment, to a hypervisor or to a device.
- **Automation first.** What can be discovered is discovered; what can be picked from the catalog is not typed.
- **Credentials only in the app.** Device passwords live in the vault and nowhere else.
- **Gatekeeper outside the app.** Access from outside the local network is not part of the app.
- **No real-environment dependency.** All development, QA, end-to-end, performance and acceptance work runs against the simulated lab
  (`docs/decisions-v1.md`, items 25 to 27). The only check that needs the real environment is the production deployment acceptance
  (JOONETM-508), performed by the Owner at deploy time; it blocks no development or QA ticket.
- **English only.** The UI is 100% English with a single locale `en`; strings still go through i18n keys.

## 4. After version 1

These items were agreed as outside version 1 on 2026-10-22 and 2026-10-23. They wait in epic JOONETM-285 and are refined into full
epics with acceptance criteria only when the Product Owner schedules them; nothing of them leaks into version 1.

- Writes to devices: a web SSH terminal and built-in actions with three risk levels (low, medium, high), a system-wide read-only
  switch.
- MariaDB and MySQL management: accounts and grants.
- Alerts and notifications (Telegram and others).
- Backup and restore of the app data and of device configuration.
- AI and MCP access: read-only first, then change proposals approved by a person.
- Topology snapshots and the difference between two of them.
- Full import and export (the CSV/JSON import of the inventory is in version 1).
- SNMP traps and a syslog receiver (JOONETM-571), a phone layout (JOONETM-572).
- Multi-tenant, SSO and OIDC, billing. Every tenant table is required to carry `org_id` (JOONETM-275), so that multi-tenant is a data change later.

## 5. Non-functional requirements

Measured with the sample lab seed and the simulated lab (JOONETM-519), not on a real network.

| Area | Target |
|---|---|
| API latency | p95 under 100 ms |
| Host discovery | a /24 in under 30 seconds; a full scan in under 3 minutes |
| Live status | a change reaches the browser in under 5 seconds after the checker detects it; default check interval 30 seconds |
| Topology canvas | 500 nodes at 50 frames per second or more; 2,000 nodes usable |
| Scale | 2,000 nodes and 10,000 VMs in the inventory; node list with filters, sort and pagination for 2,000 nodes |
| Memory | under 200 MB of RAM at homelab scale |
| Metrics | default poll every 60 seconds; the app has no time-series database of its own |
| Security | OWASP ASVS level 2 checklist, dependency and container scanning, secret leakage tests, rate limits and headers; secrets never in logs, responses (except a reveal), exports or errors; append-only audit |
| Usability | zero UI/UX defects as a requirement of the Product Owner; WCAG AA contrast; keyboard operable; correct at 1280, 1440 and 1920 px and readable at 768 px; light and dark theme |
| Operations | one binary or one container; graceful shutdown within 30 seconds; migrations that keep the previous release working so a rollback is safe; installation, upgrade and operation documents |

## 6. Roadmap

Milestones are the order of delivery (labels `m0` to `m4` in Jira).

| Milestone | Epics |
|---|---|
| M0 | JOONETM-273 product decisions, prototype and architecture; JOONETM-274 repository, CI and auto-deploy to develop |
| M1 | JOONETM-275 identity, access control and audit; JOONETM-276 device catalog; JOONETM-277 inventory; JOONETM-278 credential vault |
| M2 | JOONETM-279 auto-discovery and identification; JOONETM-280 status and live updates |
| M3 | JOONETM-281 VM sync from hypervisors; JOONETM-282 metrics; JOONETM-283 topology |
| M4 | JOONETM-284 hardening and the v1.0.0 release |
| After version 1 | JOONETM-285 writes, alerts, backup, AI and MCP and the other later work |

## 7. Development process and environments

- Git Flow: branches `feature/*` and `fix/*` from `develop`, a pull request into `develop` that must pass CI, squash merge. `main` moves only
  by the release workflow. Details: `docs/CONVENTIONS.md`.
- Every merge into `develop` builds the app and deploys it to the develop environment, so the Product Owner can always open the latest
  build. The develop host is the WSL workstation with Docker under `/opt/netmgmt-develop`; the develop domain name is decided later.
- Until the AI delivery flow exists, work is handed to AI developers by size and reviewed by the lead (JOONETM-639).

## 8. Decisions taken

No question remains open. The decisions taken when this PRD was finalised (JOONETM-287 AC2):

- The develop environment runs on the WSL workstation in Docker and only needs auto-deploy on merge; the domain comes later.
- Metrics use Prometheus with Grafana, with OpenObserve as the fallback; the choice is recorded in the architecture record of
  JOONETM-297. The sink uses the Prometheus remote-write protocol, which both accept.
- The Jira project is JOONETM and the version 1 work carries the label `v1-rewrite`.
- Three roles (Owner, Operator, Viewer) are enough.
- The non-functional targets of section 5 are accepted.
- Whether version 1 is a rewrite or a take-over of the earlier code is decided in `docs/research/takeover-vs-rewrite.md`.
