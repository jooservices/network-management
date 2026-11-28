# Engineering conventions (version 1)

One set of rules for every developer, person or AI. Jira ticket JOONETM-286 is the source; this file is the copy that lives
with the code. Every v1 ticket refers to it as "Conventions". The binding cross-ticket decisions of 2026-10-23 (JOONETM-287
AC5) are part of these rules. Section 11 says which rules the repository already enforces and which ticket adds the rest.

## 1. Repository layout (AC1)

- `cmd/netmgmt` the single binary.
- `internal/<module>` one folder per module: identity, audit, catalog, inventory, vault, discovery, status, hypervisor,
  metrics, topology, settings.
- `internal/platform/{config,db,http,log,ws,jobs,scheduler,events,secret,crypto,snmp}` shared building blocks.
- `internal/settings` the typed settings registry (JOONETM-520).
- `api/openapi.yaml` the API contract. `migrations/` SQL migrations. `web/` the React app. `deploy/` environments. `docs/` documents.
- No other package path may be used for jobs, events, secrets or crypto. There is no `internal/jobs`, no `internal/events` and
  no second event package; a ticket that says `internal/jobs` or `internal/events` means `internal/platform/jobs` or
  `internal/platform/events`.
- The generic PostgreSQL job runner lives only in `internal/platform/jobs` (JOONETM-636). The envelope crypto lives only in
  `internal/platform/crypto` (JOONETM-637). The self-redacting `Secret` type lives only in `internal/platform/secret`
  (JOONETM-304; the byte-slice key-material variant is added there by JOONETM-637).
- The shared SNMP client lives only in `internal/platform/snmp`. The discovery collector stays in `internal/discovery/snmp`.
  Status, metrics, hypervisor and discovery import `internal/platform/snmp`, never each other.

## 2. Backend rules (AC2)

- Go, latest stable at repository creation, pinned with the `toolchain` line in `go.mod`.
- Standard `net/http` with the chi router, pgx v5 and sqlc for queries, goose for migrations, `log/slog` JSON logs.
- Pass `context` everywhere. No global state. Modules talk through interfaces and never import each other's internals
  (checked by depguard, ADR JOONETM-295).
- Cross-cutting imports allowed for every module: `internal/platform/...` (including `internal/platform/snmp`),
  `internal/settings` (reader interface only) and the public interfaces of `internal/identity/authz` and `internal/audit`.
- Migrations follow expand/contract: a migration keeps the previous released image working on the new schema. Never drop or
  rename a column in the same release that stops using it, so the automatic rollback of JOONETM-293 is safe.
- Schema changes are serialised by a PostgreSQL advisory lock (`db.MigrateLockKey`): `Migrate` and `Rollback` of two instances, or of two
  test packages on one database, never run at the same time.
- Graceful shutdown: on SIGTERM stop accepting HTTP requests and jobs, finish or checkpoint within 30 s (`shutdown_timeout`,
  configurable; environment variable `NETMGMT_SHUTDOWN_TIMEOUT`).

## 3. API rules (AC3)

- Contract first: OpenAPI 3.1 in `api/openapi.yaml`. Server and TypeScript types are generated (oapi-codegen strict server,
  openapi-typescript). Base path `/api/v1`.
- Errors are RFC 9457 problem details with a stable `code`. Pagination is by cursor. Ids are UUID v7. Timestamps are UTC, RFC 3339.
- Every BE sub-task states "All paths are relative to /api/v1 (JOONETM-286 AC3)" and lists the `x-permission` of every
  endpoint it adds. `x-permission` is a name from the permission catalogue of JOONETM-314 AC1, `public` (no authentication)
  or `authenticated` (any signed-in actor).
- A POST may carry `Idempotency-Key` (1 to 255 visible ASCII characters). The middleware `internal/platform/http/idempotency`
  answers a repeat with the stored response and `Idempotent-Replayed: true`; a handler does nothing for it. The stored response is
  sealed with the vault key, kept 24 hours, and not kept when it is a 5xx or larger than 1 MiB. A request with a key may not have a
  body larger than 8 MiB.
- Health endpoints are only `/api/v1/health/live` and `/api/v1/health/ready` (JOONETM-290); never `/healthz` or `/readyz`.
  A module that needs a readiness check (vault, KEK) extends `ready`.
- Discovery paths use the prefix `/discovery/...`: `/discovery/targets`, `/discovery/targets/{id}/run`, `/discovery/runs`,
  `/discovery/runs/{id}`, `/discovery/runs/{id}/cancel`, `/discovery/runs/{id}/hosts`, `/discovery/candidates`,
  `/discovery/candidates/{id}/accept|merge|ignore|unignore|teach`, `/discovery/candidates/bulk`.
- Live data is pushed only on the WebSocket topics declared in JOONETM-434 AC2: `status.node.<id>`, `status.summary`,
  `discovery.run.<id>`, `discovery.candidates`, `discovery.probe.<id>`, `snmp.explore.<runId>`, `import.<id>`,
  `hypervisor.sync`, `inventory.node.<id>`, `topology.changed`, `vault.rotation`. A ticket that pushes live data names its
  topic and the bus event it maps from.

## 4. Frontend rules (AC4)

- React and TypeScript strict, Vite, TanStack Query and Router, react-hook-form with zod.
- MSW mocks generated from the contract (JOONETM-290 AC4) so the UI can be built before the backend.
- Vitest and Testing Library for unit tests, Playwright for e2e and visual snapshots, axe (`@axe-core/playwright`) for accessibility.
- The UI is 100% English in v1 (PO 2026-10-23): a single locale `en`, keys namespaced per feature, no Vietnamese file. Strings
  still go through i18n keys so another language can be added later without code changes.
- The visual reference for every FE sub-task is `docs/design/prototype-v1.html` and the mapping in
  `docs/design/prototype-coverage-by-story.md` (JOONETM-302, JOONETM-303). Every FE sub-task except JOONETM-302, JOONETM-303
  and the shared UI components of JOONETM-517 states "Blocked by: JOONETM-303" and writes "UI reference:
  docs/design/prototype-v1.html, screen '<name>'".
- A difference from the prototype is listed in the PR description. The reviewer accepts it unless it removes a state or an
  action shown in the prototype.
- A ticket never references Confluence, a Claude project mount or any link an AI worker cannot open.

## 5. Security rules (AC5)

- A secret is the type `secret.Secret` from `internal/platform/secret`. It redacts itself in `String()`, `MarshalJSON` and
  `LogValue`. Never log or return a secret.
- Every write goes through the permission check (`authz.Can`, JOONETM-314) and the audit writer (JOONETM-317).
- Version 1 never writes to network equipment (ADR JOONETM-300).
- No credentials, community strings or real addresses in the repository. Scan with gitleaks before pushing.

## 6. Git Flow (AC6)

- Branches `feature/JOONETM-<key>-<slug>` or `fix/JOONETM-<key>-<slug>` from `develop`. Pull request into `develop`, squash merge.
- Conventional Commits with the Jira key in the title, for example `feat(identity): JOONETM-321 sign-in with TOTP`.
- Commits carry the author identity configured for the worker; no `Co-authored-by` AI trailer.
- Branch protection (JOONETM-308): `develop` accepts squash-merged PRs with 1 approval from an account other than the author.
- There is no release branch. Release candidates are tags `vX.Y.Z-rc.N` created on `develop` commits by the release workflow
  (JOONETM-294, JOONETM-538). `main` receives no PR merges; it is only fast-forwarded by the release workflow to the approved
  commit, which it tags `vX.Y.Z`.
- Hotfix: `fix/JOONETM-<key>-<slug>` from the release tag `vX.Y.Z`, reviewed in a PR targeting `main` (review only; the merge
  button is blocked), released by the same workflow with `hotfix=true` as `vX.Y.(Z+1)` (`main` fast-forwarded to the fix
  commit). The workflow then back-merges `main` into `develop` with a merge commit, or opens a PR "Back-merge vX.Y.Z" when
  there is a conflict.

## 7. Ticket template (AC7)

- Story: `## Business requirement` ("As ... I want ... so that ..."), `## AC` (AC1..), `## Technical`, `## Definition of done`.
- Task and Sub-task: `## Business requirements`, `## AC`, `## Scopes`, `## Tests`, `## Technical`.
- Sub-task summary prefix: `BE:`, `FE:`, `QA:`, `QA-UI:`, `OPS:`, `ADR:`.
- `## Technical` contains a line "Blocked by: KEY, KEY" and the same dependencies exist as Jira "Blocks" links. QA sub-tasks
  are blocked by the BE, FE and OPS sub-tasks of their own story. FE sub-tasks that can run on MSW mocks are blocked only by
  JOONETM-290 and JOONETM-517.
- Labels: `v1-rewrite`, milestone `m0` to `m4`, an area label, `aiflow-hold` or `aiflow-ready`.
- No acceptance step inside a Dev or QA sub-task may need a person or the real environment. All development, QA, end-to-end,
  performance and acceptance work runs against the simulated lab of JOONETM-519 (Docker Compose on isolated networks: snmpsim
  agents serving committed walk fixtures `fixtures/walks/<vendor>-<model>.snmprec`, govmomi vcsim, TrueNAS and Synology API
  mocks, a VirtualBox SSH stub, plain hosts for ICMP/TCP/ARP and a scale generator for 2,000 nodes and 10,000 VMs) and the
  sample lab seed (`netmgmt seed sample-lab`; fictional names and addresses in 10.99.0.0/16 and 10.98.0.0/16). The lab
  creates its own test credentials (committed non-secret values in `deploy/lab/.env.example`, or generated at start).
- No ticket references real homelab IP addresses, real device credentials, the real ESXi host, external inventory pages,
  external monitoring tools, "compare with the device UI" or inputs supplied by the Owner. Checks that truly need production
  belong only to the production deployment acceptance (JOONETM-508), performed by the Owner at deploy time (label `human-qa`,
  Require human = Yes; AI Flow never picks a `human-qa` ticket). It blocks no dev or QA ticket. The real inventory is imported
  at deploy time through the CSV/JSON import (JOONETM-361).
- Every FE sub-task contains the "UI quality" AC block of section 10 and lists its loading, empty, error and no-permission
  states with their wording.

## 8. Common Definition of done (AC8)

- CI green.
- Tests for every AC.
- Backend coverage at least 80% on changed packages (`make coverage-gate`; a package that is below 80% today is listed in
  `tools/coveragegate/baseline.txt` and may not go down; generated code is not counted).
- `errcheck`, `gosec`, `revive` and the module boundaries (`depguard`, ADR 0001) pass on the code the change adds (`make lint-golangci`);
  the findings that exist today are debt that does not block.
- OpenAPI updated and generated code in sync.
- Migration up and down tested, and expand/contract respected (section 2).
- Documents under `docs/` updated when behaviour changes.
- PR title is a Conventional Commit with the Jira key. Release notes are generated by JOONETM-294; there is no hand-edited `CHANGELOG.md`.
- No secret in the diff.
- Test data builders for new domain types are added under `internal/testutil/<module>` and `web/src/test/builders`.
- Deployed on develop after merge, and the changed behaviour checked there.
- For a ticket with UI, the UI quality gate of section 10 passed.

## 9. Definition of ready (AC9)

A story moves from `aiflow-hold` to `aiflow-ready` only when all of these are true:

- PRD v1 (`docs/prd-v1.md`, JOONETM-287), the prototype (`docs/design/prototype-v1.html`, JOONETM-302 and JOONETM-303) and the
  ADRs (`docs/adr/`) are merged in the repository (approval delegated per JOONETM-287 AC4).
- Every "Blocks" dependency is Done, or in progress with its contract merged.
- The UI reference screen exists in the prototype for a story with FE work.
- Open questions on the ticket are answered or decided per JOONETM-287.

## 10. UI quality gate (AC10)

Owner requirement: zero UI/UX defects. It is part of the Common Definition of done for every FE sub-task.

- (a) Every state is implemented as in the prototype: loading skeleton; empty state with the prototype wording and its primary
  action; error state showing the problem `detail` in plain words with Retry and the request id; no-permission state (control
  disabled with a hover hint naming the missing permission from JOONETM-314; a direct URL shows "You do not have permission
  to view this"); success feedback (toast or inline); vault-locked state where secrets are involved.
- (b) Plain-language wording and error messages; no raw codes, stack traces or JSON shown to the user.
- (c) Keyboard operable, visible focus, labels and aria attributes, WCAG AA contrast, no layout shift after load.
- (d) Correct at 1280, 1440 and 1920 px wide and at tablet width 768 px: no clipping, overlap or horizontal scroll.
- (e) Light and dark theme.
- (f) Playwright screenshot comparison against the prototype screen at those widths, zero console errors, zero failed network
  calls during the test.
- Tests: Playwright, axe (no serious or critical violation) and a visual snapshot; each state covered by a component test.
- Each Story with an FE sub-task also has one "QA-UI: end-user walkthrough of <screens>" sub-task that follows the story's user
  journey as a first-time user and records every friction and defect. The story is not Done while any UI/UX defect is open.
- The shared components that enforce this gate are built in JOONETM-517.

## 11. Adoption status

Where the repository does not yet enforce a rule above, this table is the record. It is updated by the ticket that closes the gap.

| Rule | State in the repository | Ticket that closes it |
|---|---|---|
| sqlc queries (section 2) | pgx is used directly; no sqlc configuration | JOONETM-296, JOONETM-342 |
| oapi-codegen, openapi-typescript and MSW handlers (section 3) | `make generate` writes `internal/platform/http/api`, `web/src/api/generated` and `web/src/mocks/generated`; the CI `contract` job fails when they are stale. The three platform operations (`health/live`, `health/ready`, `version`) are served through the generated interface and models; the module handlers do not implement it yet, and `web/src/api/client.ts` is still the hand-written stand-in | each feature story (server), JOONETM-522 (client) |
| `x-permission` names (section 3) | the contract and `api/permissions.yaml` use the 20 names of JOONETM-314; the server code still checks the older names (`node.read`, `credential.write`, `users.write`, ...); `api/permissions.yaml` lists them as `previous_names` | JOONETM-324, JOONETM-326 |
| Request and response schemas | most operations of the contract carry a description but no schema; each feature adds its schemas in its first BE sub-task | the feature stories |
| `internal/platform/ws`, `scheduler` (section 1) | WebSocket hub is `internal/live`; the scheduler is in `internal/platform/jobs` | JOONETM-434, JOONETM-518 |
| `internal/platform/snmp` (section 1) | SNMP code is inside the modules that use it | JOONETM-416 |
| Branch protection (section 6) | not configured yet; the repository is public, so GitHub offers it | JOONETM-308 |
| Markdown lint | the `docs` job of the CI workflow lints this file and `README.md` | done by JOONETM-286 |
