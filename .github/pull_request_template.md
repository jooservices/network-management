## Jira key

<!-- JOONETM-nnn -->

## What changed

## How tested

## Screenshots (UI changes only)

## Differences from the prototype

<!-- UI changes: list every difference from docs/design/prototype-v1.html and why, or write "none". -->

## Definition of done (docs/CONVENTIONS.md sections 8 and 10)

- [ ] CI green
- [ ] Tests for every acceptance criterion
- [ ] Backend coverage at least 80% on changed packages (`make coverage-gate`)
- [ ] `make lint-golangci` passes on the new code
- [ ] OpenAPI updated and generated code in sync
- [ ] Migration up and down tested, expand/contract respected
- [ ] Documents under `docs/` updated when behaviour changes
- [ ] PR title is a Conventional Commit with the Jira key
- [ ] No secret in the diff
- [ ] UI quality gate (section 10) passed, for a change with UI
