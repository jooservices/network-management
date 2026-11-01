# Engineering conventions (version 1)

One set of rules for every developer, person or AI. Jira ticket JOONETM-286 is the source; this file is the copy that lives
with the code.

## Layout
- `cmd/netmgmt` the single binary. `internal/<module>` one folder per module (identity, audit, catalog, inventory, vault,
  discovery, status, hypervisor, metrics, topology, settings).
- `internal/platform/{config,db,http,log,secret,crypto,jobs,events,snmp}` shared building blocks. Jobs, events, secrets and
  crypto live only here.
- `api/openapi.yaml` the API contract. `migrations/` SQL migrations. `web/` the React app. `deploy/` environments. `docs/` documents.

## Backend
- Go, standard `net/http` with the chi router, pgx v5 for PostgreSQL, goose for migrations, `log/slog` JSON logs.
- Pass `context` everywhere. No global state. Modules talk through interfaces and never import each other's internals.
- Migrations follow expand/contract: the previous release must still work on the new schema. Never drop or rename a column
  in the same release that stops using it.
- Shut down gracefully on SIGTERM within `NETMGMT_SHUTDOWN_TIMEOUT` (default 30 s).

## API
- Contract first in `api/openapi.yaml`. Base path `/api/v1`. Errors are RFC 9457 problem details with a stable `code`.
- Cursor pagination, UUID v7 ids, UTC timestamps in RFC 3339.
- Health is only `/api/v1/health/live` and `/api/v1/health/ready`.
- Every endpoint names its permission in `x-permission` (`public`, `authenticated` or a name from the permission catalogue).

## Security
- A secret is the type `secret.Secret`. It prints as `[redacted]` everywhere. Never log or return a secret.
- Every write goes through the permission check and the audit writer. Version 1 never writes to network equipment.
- No credentials, community strings or real addresses in the repository. Scan before pushing.

## Frontend
- React, TypeScript strict, Vite, TanStack Query and Router. 100% English with i18n keys (one locale, `en`).
- The visual reference is `docs/design/prototype-v1.html`. A difference from it is listed in the pull request.

## Git
- Branches `feature/JOONETM-<key>-<slug>` or `fix/...` from `develop`. Squash merge into `develop`.
- Conventional Commits with the Jira key, for example `feat(identity): JOONETM-321 sign in with TOTP`.
- `main` is only moved by the release workflow.

## Tickets
- Story: Business requirement, AC, Technical, Definition of done. Sub-task: Business requirements, AC, Scopes, Tests, Technical.
- A returned ticket is reviewed against its AC and Tests. Two failed rounds and Claude builds it (see Jira JOONETM-639).
