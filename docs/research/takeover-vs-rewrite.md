# Take over the existing code or rewrite? (decision record)

- Status: accepted, decided by the Product Owner on 2026-10-21 and confirmed on 2026-11-01; recorded under the decision authority
  delegated in JOONETM-287 AC4
- Ticket: JOONETM-287 (AC6)
- Date written: 2026-11-28

## Context

Network Management was first built as a Laravel 13 modular monolith with a React single-page app (Jira JOONETM-1 to JOONETM-272,
the "old program"). It used PostgreSQL together with MongoDB and Redis. Its state when it was set aside, as the tickets record it:

- 272 tickets: 147 Done and 125 Declined (Jira, read on 2026-11-28).
- The read-only discovery epic (JOONETM-181) was never implemented: its probe did not exist (stated in the description of the
  version 1 discovery epic, JOONETM-279). Discovery is the main promise of the product.
- The Product Owner judged the user interface badly designed and buggy (JOONETM-288, "PO 2026-10-21").

The Product Owner then set these requirements for version 1 (JOONETM-273, `docs/prd-v1.md`): PostgreSQL as the only store,
read-only access to devices, a prototype of every screen approved before coding, and a product that a small team can install and
operate. The old repository is not part of this workspace and has no remote, so no figure about the quality or size of its code is
claimed in this record.

## Options considered

| Option | Why it was not chosen |
|---|---|
| **Take over** the Laravel code and finish the old epics | The Product Owner decided on 2026-10-21 that the old Laravel code and the old UI are not reused. The discovery probe, the core promise, did not exist, so the largest part of the value would still be new work. The stack (PHP with PostgreSQL, MongoDB and Redis) is not "PostgreSQL only". |
| **Keep the Laravel back end and rebuild only the UI** | The old back end would stay a PHP application with a second and third data store, against the PostgreSQL-only requirement, and it would keep the discovery gap. The UI is rebuilt in any case, so the saving would only be the back end, which is the part with the unimplemented core feature. |
| **Rewrite** in Go with PostgreSQL and React, using the old tickets only as a reference for the domain | Chosen. |

## Decision

Version 1 is a rewrite from scratch in a new repository: a Go back end that is one binary, PostgreSQL as the only data store,
and a new React UI built from the approved prototype. The old code and the old UI are not reused (Product Owner, 2026-10-21; confirmed
2026-11-01). What is kept from the old program is knowledge, not code: the domain model of inventory (JOONETM-33), vault
(JOONETM-77), topology (JOONETM-53) and discovery (JOONETM-181), and the working practices contract-first API, strict static analysis
and MSW mocks (JOONETM-286).

## Consequences

- All open tickets of the old program were declined on 2026-11-01. Each carries a comment that names its replacement in the version 1
  backlog (JOONETM-273 onward, label `v1-rewrite`). The 147 Done tickets stay as history.
- The old data is not migrated: the dump of the old database is only a reference for the domain model (JOONETM-296). The real
  inventory is imported at deploy time through the CSV/JSON import, and development uses the sample lab (`docs/decisions-v1.md`,
  items 25 to 27).
- Every feature of version 1 is new work, including the ones the old program had delivered. The cost is accepted because the old
  code is not reused (see above) and because the architecture decisions of `docs/adr/` apply to the new code from the first commit.
- The risk of losing behaviour that only the old code showed is limited by reading the old tickets named above when a version 1 story
  is refined; the old tickets are the only record of it available in this workspace.
