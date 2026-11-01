# Lessons from handing work to Codex, Grok and Claude

Written while building v1 without AI Flow (Jira JOONETM-639). Improve the hand-over template from this list at least once per milestone.

| # | Ticket | What happened | What the next hand-over must do |
|---|--------|---------------|---------------------------------|
| 1 | JOONETM-305 (Grok) | Passed review round 1. The prompt carried the full AC, the exact commands, the allowed folder and "do not push". | Keep this prompt shape: ticket text, scope folder, commands, tests that must pass, hand-back format. |
| 2 | JOONETM-522 (Grok) | The agent used all 100 turns while still fixing tests and never committed or reported. Work existed only as uncommitted files. | Give every hand-over a turn budget that fits the size (M+ about 120-150), and ask for a commit after each logical step, not at the end. Always ask for a short final report. |
| 3 | JOONETM-522 (Grok) | Review found a real accessibility defect (button label "Account menu for X" while the visible text is "VV": axe `label-content-name-mismatch`). | Put the known accessibility pitfalls in the template: accessible name must contain the visible text; run the full Playwright matrix, not one project. |
| 4 | Quota | Codex hit its usage limit mid-day. | Run `scripts/ai/quota-check` before every hand-over. If Codex is out, hand to Grok; if both are out, Claude builds it. Record the fallback in the ticket. |
| 5 | Sonar / gitleaks | The scan picked up generated and vendored files (`node_modules`, the built prototype) and a sample-data string that looked like a key. | Keep `sonar-project.properties` exclusions in the repository; keep sample data free of key-like strings next to the word "credential". |
| 6 | OpenAPI file | The hand-written flow-style YAML was invalid for weeks because a summary contained `?` and `,`. | Validate the file with a YAML parser in CI; require double quotes around summaries. |

## Method in one paragraph

Claude codes large tasks. Small and medium tasks go to Codex, upper-medium to Grok, after a quota check. When an agent reports done, Claude re-runs lint, typecheck, tests, build and the secret and Sonar scans, and writes "Review round N: PASS/FAIL" with numbered findings on the ticket. A FAIL goes back to the same agent with the findings (at most two rounds); after that Claude builds it and records what the hand-over lacked here.
