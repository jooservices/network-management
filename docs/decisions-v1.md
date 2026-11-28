# Binding decisions of version 1

These are the decisions that every ticket of the version 1 rewrite, and every person or AI that works on it, applies without asking.
They were taken under the decision authority that the Product Owner delegated on 2026-10-23, and the owner clarification of
2026-10-24 (items 25 to 30). The source is Jira ticket JOONETM-287 (AC5); this file is the copy that lives with the code, with the
same wording. A later change of scope is a new decision recorded in that ticket first.

1. Sources live in the repository and are produced by this program (they are not inherited files): `docs/design/prototype-v1.html` and `docs/design/prototype-coverage-by-story.md` (JOONETM-302, JOONETM-303), `docs/prd-v1.md` and `docs/research/takeover-vs-rewrite.md` (this ticket, AC6), `docs/research/device-catalog.md` (JOONETM-335); the repository and skeleton are created by JOONETM-576. No unreachable links.
2. No human gates in Dev/QA tickets (AC4).
3. Develop host = WSL workstation, Docker, `/opt/netmgmt-develop`; develop and QA discover only the simulated lab of JOONETM-519 on the same host (isolated Docker networks 10.99.0.0/16 and 10.98.0.0/16); develop QA runs on a disposable compose project (docker compose -p netmgmt-qa, own empty database), never on the shared develop database.
4. Branch protection allows AI merges: 1 approving review from an account with write access (the AI Flow reviewer account), author and approver different accounts, CODEOWNERS notify only, code-owner review not required.
5. Permission catalogue in JOONETM-314 is the single source (20 names including `discovery.snmp_explore`).
6. First-run setup is two calls: `POST /api/v1/setup/begin` and `POST /api/v1/setup/complete` (JOONETM-312).
7. Platform packages `internal/platform/{config,db,http,log,ws,jobs,scheduler,events,secret,crypto}` and `internal/settings`; one generic PostgreSQL job runner and one platform crypto package.
8. Health endpoints `/api/v1/health/live` and `/api/v1/health/ready` only.
9. UI 100% English, single locale `en`.
10. Zone optional, seeded zone "Unassigned"; node name unique case-insensitively within a zone.
11. Credentials belong to a node (optional service); both null = automation credential.
12. VM lifecycle present → missing (1 sync) → gone (2 syncs); purge only by setting or Owner action.
13. Status model online|degraded|offline|unknown|maintenance + flags flapping, unreachable.
14. Fingerprint confidence formula and thresholds 90 / 50.
15. One scan pipeline orchestrator under JOONETM-404.
16. Every endpoint used by FE/QA is owned by exactly one BE sub-task.
17. UI quality gate and QA-UI walkthrough per story (JOONETM-286 AC10).
18. Sub-tasks that cannot be one PR are split.
19. QA depends only on same or earlier epics.
20. Ticket template headings (JOONETM-286 AC7).
21. All API paths relative to `/api/v1`, `x-permission` per endpoint, discovery prefix `/discovery/...`. `discovery.snmp_explore` replaces `node.snmp_explore`.
22. WebSocket topics declared in JOONETM-434 AC2.
23. Dependencies are Jira "Blocks" links plus a "Blocked by:" line.
24. Placeholders JOONETM-636, JOONETM-637, JOONETM-638 until real keys exist.
25. No real-environment dependency: all dev, QA, e2e, performance and acceptance work runs against the simulated lab of JOONETM-519 (SNMP simulators with committed walks, ESXi simulator, TrueNAS and Synology API fakes, VirtualBox SSH stub, plain ICMP/TCP/ARP hosts, scale generator 2,000 nodes / 10,000 VMs) with lab-generated test credentials; no ticket references real addresses, real credentials or external tools of the owner.
26. Checks that need production are the production deployment acceptance of JOONETM-508, performed by the owner at deploy time (release JOONETM-502); generic items only; blocks no dev or QA ticket; human ticket.
27. Seed data is the sample lab seed (`deploy/lab/sample-seed.yaml`, JOONETM-519 AC7; fictional names, addresses in 10.99.0.0/16 and 10.98.0.0/16; loaded by `netmgmt seed sample-lab`, JOONETM-588) used by demo, dev and e2e; the real inventory is imported at deploy through the CSV/JSON import.
28. Fingerprint rules and curated catalog entries are verified against committed walk fixtures `fixtures/walks/<vendor>-<model>.snmprec` served by the simulator (JOONETM-345).
29. Prototype, PRD and research are produced by this program: prototype by JOONETM-302/303, PRD and takeover-vs-rewrite record by this ticket, device catalog research by JOONETM-335, repository by JOONETM-576; all FE sub-tasks except 302, 303 and the shared UI chain of JOONETM-517 are blocked by JOONETM-303.
30. Release wording: "production deployment acceptance (JOONETM-508)" replaces any PO acceptance on real hardware.
