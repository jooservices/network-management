# network-management

Network Management helps a small team see and understand its own network: it finds devices, keeps an inventory, stores the
passwords for them in an encrypted vault, draws the topology, and shows whether each device is up. It only reads from devices;
it never changes them.

Version 1 is a rewrite in Go (backend), PostgreSQL (data) and React (web). The work is tracked in Jira project JOONETM
(epic JOONETM-273 explains how to read it).

## Where things are

| Path | What | Produced by |
|---|---|---|
| `docs/README.md` | Index of every product document | JOONETM-576 |
| `docs/design/` | The approved UI prototype and its coverage table | JOONETM-302, JOONETM-303 |
| `docs/adr/` | Architecture decisions, one short file each | JOONETM-289 |
| `docs/CONVENTIONS.md` | How we write code, branches, commits and tickets | JOONETM-286 |
| `deploy/lab/` | The simulated device lab used by tests | JOONETM-519 |

## Run it

Instructions are added by JOONETM-306 (local environment) and JOONETM-304 (backend skeleton). Until then this repository only
contains the skeleton.
