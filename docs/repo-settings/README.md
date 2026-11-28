# Repository settings

GitHub enforces the Git flow of `docs/CONVENTIONS.md`. The rulesets below are applied with `gh api` and stored here as JSON.

| Ruleset | File | Effect |
|---|---|---|
| `develop` | `develop.json` | Changes only by pull request, squash merge only; checks `backend`, `frontend`, `contract`, `image` must pass and the branch must be up to date; stale approvals dismissed; linear history; no force push, no deletion. |
| `main` | `main.json` | No direct push, no pull request merge, no force push, no deletion. Only a bypass actor may move it. |
| `release tags` | `tags.json` | Tags `v*` cannot be created, moved or deleted except by a bypass actor. |

Decisions:

- **No approving review is required** (owner decision 2026-11-29). The project does not use a separate reviewer account; the
  required checks are the gate. `CODEOWNERS` only notifies and "Require review from Code Owners" is off.
- **No bypass actor exists yet.** The release workflow (JOONETM-294, JOONETM-538) does not exist. When it is built it needs a
  bypass entry in `main.json`, `tags.json` and `develop.json` (its back-merge is a merge commit and must pass the linear-history
  rule); that entry is added then, with its actor id. Until then nobody can move `main` or create a `v*` tag.
- No `release/*` rule exists because there is no release branch.
- Repository merge settings: squash merge only, branch deleted after merge.

Apply or update (needs repository admin):

```bash
gh api -X POST repos/jooservices/network-management/rulesets --input docs/repo-settings/develop.json
gh api -X PUT  repos/jooservices/network-management/rulesets/<id> --input docs/repo-settings/develop.json   # update
gh api -X PATCH repos/jooservices/network-management \
  -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false -F delete_branch_on_merge=true
```
