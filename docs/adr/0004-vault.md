# ADR 0004: Vault encryption, key storage and key rotation

- Status: accepted (decision authority delegated per JOONETM-287 AC4)
- Ticket: JOONETM-298, part of JOONETM-289
- Date: 2026-11-29

## Context

The application stores the credentials of a whole network: SSH, web, SNMP and API secrets, plus the automation profiles that
the backend uses to read devices. A stolen database, or a stolen backup of it, must not reveal them. The same mechanism also
protects the TOTP secrets of users and the stored answers of idempotent requests, because those can hold secrets too.

The product is run by a small team as one binary with one PostgreSQL database (ADR 0002). It is read-only toward devices, but
the backend itself needs the plaintext of a secret without a person present (scans, polls, hypervisor sync). That rules out
any design in which only a human can unlock a secret.

## Decision

1. **Envelope encryption, one data key per secret version.** For every secret the code draws a random 256-bit data key (DEK)
   from `crypto/rand` and encrypts the value with AES-256-GCM and a random 96-bit nonce (`internal/platform/crypto/crypto.go:119-140`).
   The DEK is wrapped by the key-encryption key (KEK), also AES-256-GCM with its own random nonce. The envelope is a JSON
   document `{v, kek, wdek, wn, n, c}` stored in a `bytea` column (`crypto.go:100-107`, `migrations/00006_vault.sql:12`). The
   DEK is zeroed after use (`crypto.go:123,213`). Only the Go standard library is used.
2. **The associated data binds a ciphertext to its owner.** The value is sealed with an AAD that names its row and, for a
   credential, its version: `credential:<id>:v<version>` (`internal/vault/vault.go:81-83`), `profile:<id>`
   (`internal/vault/profiles.go:44`), and the user id for a TOTP secret (`internal/identity/users.go:226,242`). The wrapped
   DEK is bound to the KEK id (`crypto.go:140`). A row copied to another id or version fails to open with `ErrTampered`
   (`crypto.go:157-160`, test `TestAADBindsEnvelopeToItsOwner`). The target AAD adds the organisation id (see the gaps below).
3. **The KEK is a 32-byte key in a file outside the database volume.** The file holds one line of base64. It must have
   mode 0600 or tighter: the loader refuses a file that group or others can read (`crypto.go:62-69`) and the generator creates
   it with `O_EXCL` and mode 0600 so it never overwrites a key (`crypto.go:82-84`). The KEK id is the first 4 bytes of the
   SHA-256 of the key, 8 hex digits, so it can be shown and logged (`crypto.go:37-47`). The key is never written to PostgreSQL.
   - **Production:** `NETMGMT_KEK_FILE` is required, and a missing file is an error, never a new key, because a new key would
     make every stored secret unreadable (`cmd/netmgmt/main.go:207-218`). The key is created once with `netmgmt kek create`
     (key to stdout, id to stderr, `cmd/netmgmt/commands.go:213-219`) and mounted as a secret.
   - **Local environment:** with no path the loader uses `.tmp/netmgmt.kek` and creates it on first start with a warning that
     names the path and the key id, never the key (`main.go:207-231`). This convenience exists only when `ENV` is `local`.
   - **Start and readiness:** the server does not start without a loadable KEK (`main.go:113-116`). The readiness check `kek`
     seals and opens a probe value (`internal/obs/system.go:128-142`, registered at `main.go:153`).
4. **Rotation of the KEK is a re-wrap, not a re-encryption.** `netmgmt vault rotate-kek --old <file> --new <file>` loads both
   keys and re-wraps every DEK of `credentials`, `credential_versions`, `credential_profiles` and `users.totp_secret` from the
   old to the new KEK (`internal/platform/crypto/crypto.go:177-199`, `internal/vault/profiles.go:214-320`). The ciphertext is
   not touched. The run can be stopped and started again: it selects only rows whose envelope names the old KEK id, so rows
   already moved are skipped, and a second run moves 0 (test `TestKEKRotationMovesEverythingAndIsRepeatable`). After it, the
   operator points `NETMGMT_KEK_FILE` at the new file and restarts. The old file is kept until a run reports 0 remaining rows.
   Rotation writes the audit event `vault.kek.rotated` (`profiles.go:317`).
5. **Rotation of a secret value keeps its history.** A new value gets version n+1 with a new DEK and a new AAD; every version
   stays sealed in `credential_versions` and can be restored (`vault.go:292-330`, `migrations/00006_vault.sql:21-27`). Secrets
   older than 90 days are flagged (`vault.go:29`).
6. **Revealing a secret to a person is gated by permission, a reason, a fresh code and audit.** (The permission names in this ADR are the
   ones the code checks today; the catalogue of JOONETM-314 renames them, for example `credential.reveal` to `vault.reveal`, in
   JOONETM-324: see `docs/CONVENTIONS.md` section 11.) In this order: the permission
   `credential.reveal` in the zone of the node (`vault.go:449`); a written reason of at least 5 characters (`vault.go:452`); a
   limit of 5 reveals per person per minute (`vault.go:417-433`); a TOTP step-up code that cannot be reused inside its window
   (`internal/identity/users.go:324-353`, column `users.totp_last_step`). A wrong code is audited as
   `credential.reveal.denied` (`vault.go:460`). A successful reveal updates `last_revealed_at` and writes `credential.revealed`
   with the reason in the same transaction (`vault.go:474-478`). The audit entry never holds the secret. Reveal is not
   grantable to API tokens (`internal/identity/tokens.go:31`).
7. **The backend reads a secret through a Go call, never through HTTP.** `Use` opens a secret for a collector and records
   `credential.used` with the purpose (`vault.go:485-498`); no route reaches it.
8. **Memory hygiene.** Secrets travel as `secret.Secret`, which prints `[redacted]` in `String`, `GoString`, `fmt`, JSON, text
   and `slog` (`internal/platform/secret/secret.go:26-32`); the logger also drops attributes named like a secret
   (`internal/platform/log/log.go:27`). The plaintext is held as long as the operation needs it.
9. **KEK backup (after v1).** A KEK that is lost cannot be recovered; stored secrets must then be entered again. The procedure
   is manual and documented once in `docs/ops/vault.md` by JOONETM-390 and JOONETM-403: keep two offline copies of the key
   file away from the server and away from the database dump, record the key id, test a restore on a new host from a dump and
   the key. An in-app backup is JOONETM-512 and is not part of v1.

### Threat model

| Threat | What the attacker has | Control that defeats it |
|---|---|---|
| Database dump | Every table, including `credentials.secret`, `credential_versions.secret`, `credential_profiles.secret`, `users.totp_secret` | Every value is an AES-256-GCM envelope under a per-secret DEK wrapped by a KEK that is not in the database. Without the KEK file the dump yields ciphertext, the KEK id and the version number; labels, usernames and node names are plaintext. |
| Backup leak | A `pg_dump` file or a volume snapshot | Same as above, and the operating rule that the KEK is never stored next to the dump (`docs/ops/backup.md`). The idempotency store is sealed too (`internal/platform/http/idempotency/recorder.go:67-72`). A backup of the KEK itself is the open risk, see the gaps. |
| Log leak | Application logs and error messages | `secret.Secret` redacts in every output form; the logger drops attributes named `password`, `token`, `secret`, `community`, `authkey`, `privkey`, `apikey`, `totp` and similar; audit entries record the label and the reason, never the value; the KEK warning names the path and the key id only (`main.go:229`). The automated canary hunt is JOONETM-401 and JOONETM-543. |
| Insider with the Viewer role | A signed-in user with read-only permissions | The Viewer role has `credential.read` and no `credential.reveal` (`migrations/00004_identity.sql:95`); the API never returns a secret in a list or a detail; a reveal needs the permission, a reason and a fresh code; Viewer cannot create tokens. |
| Stolen session of an Operator | A session cookie of someone who may reveal | A reveal needs a fresh authenticator code that was not used before, is rate limited and is audited with the reason. It does not stop a person who holds the cookie and the authenticator. |
| Stolen KEK file together with the database | Both halves | Not defeated by this design. The key is a plain file readable by the service user. Mitigation is operational: mode 0600, mounted as a secret, rotation when someone who could read it leaves. |

## Options considered

| Option | Why it was rejected |
|---|---|
| HashiCorp Vault, or another external secret store (cloud KMS, Infisical) | A second service to install, unseal, back up and upgrade, for a product whose promise is one binary and one database. The backend needs plaintext without a person present, so the store would have to trust the app with a long-lived token, which moves the secret one step without removing it. A pure KMS wrap of the KEK stays possible later behind the same file interface. |
| `age` or libsodium secretbox | Both seal well, but neither gives a per-secret DEK with a KEK id and AAD binding without extra code on top. `age` is aimed at files and recipients, and libsodium means a cgo dependency or a third-party port. AES-256-GCM from the Go standard library does the same job with no dependency (JOONETM-637 allows only the standard library). |
| PostgreSQL `pgcrypto`, or disk and volume encryption only | `pgcrypto` needs the key inside the SQL session, so it appears in statement logs and `pg_stat_activity`, and a dump taken by a database administrator is no better protected. Disk encryption protects a stolen disk but not a dump, a backup or a database administrator, which is the case this ADR exists for. It can be added on top, never instead. |
| One shared application key, no per-secret data key | A leaked key, or a nonce collision, exposes everything, and rotation would have to re-encrypt every secret. With a DEK per secret and a wrapped DEK, rotation touches only 32-byte wrapped keys and a stolen DEK exposes one secret. |
| The KEK stored in the database, or derived from a password | A key in the database is in the dump, which defeats the purpose. A key derived from a password cannot start unattended after a reboot, and a strong password still ends up in a shell history, an environment variable or a file. |
| An asymmetric key pair per secret (RSA or X25519) | The backend must decrypt every secret to use it, so the private keys would have to be kept next to the public ones. It adds cost and key management with no extra protection against a stolen database. |
| The KEK in an environment variable or an OS keyring | The environment is visible in process listings and crash dumps; a keyring does not exist in a container. Neither is implemented (see the gaps). The file default stays; both may be added behind the same loader. |

## Consequences

- A database dump or a backup alone reveals no secret value. It does show metadata: labels, usernames, kinds, node names,
  versions, ages and which KEK id each envelope uses.
- The KEK file is the single point of loss. Losing it makes every stored secret unrecoverable; everything else survives.
  Rotation is cheap because it moves wrapped DEKs only.
- The service holds the KEK and the plaintext in its memory while it runs. An attacker who controls the running process
  or can read the key file as the service user is not stopped by this design.
- Because the app refuses to start without the KEK, a missing key file in production is a visible failure, not a silent
  empty vault.
- The AAD uses `credential:<id>:v<version>`, so restoring an old version requires its own sealed row; versions cannot be
  swapped.

### State of the repository on 2026-11-29 (measured) and the ticket that closes each gap

| Decision or ticket AC | Repository today | Closes it |
|---|---|---|
| DEK 256-bit, AES-256-GCM, 96-bit nonce, wrapped by the KEK | Implemented in `internal/platform/crypto/crypto.go:118-141`, used by the vault, the identity TOTP secrets and the idempotency store | already true |
| AAD = secret id, org id and version | The AAD holds the id and the version only. There is no `org_id` on `credentials`, `credential_versions` or `credential_profiles` (`migrations/00006_vault.sql`). TOTP secrets use the bare user id as AAD | JOONETM-391 (AAD with the organisation id); the `org_id` column itself: no ticket yet; to be raised with the tenant-column work of ADR 0002 |
| KEK id = first 8 bytes of SHA-256 in hex | The id is the first 4 bytes, 8 hex digits (`crypto.go:45`); the ticket text says 8 bytes. Both sides disagree and the code is what runs | JOONETM-391 (decide and align the text or the code before the first release) |
| KEK from a file, mode 600, never in PostgreSQL | File only, mode check on load, creation refuses overwrite | already true |
| KEK from an environment variable or the OS keyring | Not implemented; only `NETMGMT_KEK_FILE` is read (`cmd/netmgmt/main.go:208`). Env-var KEK for local development is specified by JOONETM-391 | JOONETM-391 (environment variable); OS keyring: no ticket yet; to be raised if wanted |
| App refuses to start without the KEK; readiness reports its state | The server returns an error and does not start (`main.go:113-116`); readiness check `kek` exists. The ticket text and JOONETM-385 describe a "locked" state where the app starts and answers `vault_locked`; that is not implemented | JOONETM-391 (locked state) and JOONETM-477 (readiness details); note the contradiction between "refuses to start" in this ticket and "still starts, vault locked" in JOONETM-385 AC2 |
| Keyring with several KEKs and an active id in `vault_settings` | Not implemented. A process holds one KEK; rotation is offline with two files and a restart. There is no `vault_settings` table | JOONETM-391 (keyring), JOONETM-402 (rotation and reload) |
| Rotation as a job of the generic job runner | Rotation is a CLI command run in the foreground, with no checkpoint table and no progress record; the batch size is 100 and each row is its own statement. `docs/ops/vault.md` says "in one transaction", which the code does not do (`profiles.go:214-320`). A generic job runner and scheduler exist in `internal/platform/jobs` (queue with `FOR UPDATE SKIP LOCKED`, wired in `cmd/netmgmt/main.go`), but rotation does not use them | JOONETM-402 (checkpoints, batches, run through the runner), JOONETM-589 (progress in Settings > Vault); JOONETM-636 states what the runner still lacks |
| Old KEK retired only after 0 rows remain | Left to the operator; the command prints how many it moved, and Settings > Vault is said to show old-key counts in `docs/ops/vault.md` but that page is not built | JOONETM-402, JOONETM-589, JOONETM-403 |
| Secret value rotation keeps versions | Implemented with history and restore | already true |
| `secret.Secret` redacts in `String`, `MarshalJSON` and `LogValue` | Implemented, plus `GoString`, `fmt` and text forms (`internal/platform/secret/secret.go:26-32`). The byte-slice variant for key material is not there | JOONETM-637 (byte-slice variant) |
| Plaintext zeroed after use | Only the DEK is zeroed. The plaintext returned by `Open` and the `string` copy inside `Secret` are not zeroed (`crypto.go:144-162`, `vault.go:93-103`) | JOONETM-401 (zeroing in the broker); no ticket yet for the `Open` result |
| Lint rule on `.Reveal()` and the canary leak test | Not present | JOONETM-401, JOONETM-543 |
| Reveal gating: permission, reason, step-up code, audit | Implemented, with a rate limit of 5 per minute kept in process memory (`vault.go:417`), so it resets on restart and is per process | already true; a persistent rate limit: no ticket yet; to be raised |
| KEK backup and restore | Described in `docs/ops/vault.md` and `docs/ops/backup.md` in two lines; no restore drill, no `NETMGMT_KEK_DIR` | JOONETM-390 and JOONETM-403 |
| Threat model document | This ADR holds the four rows required by the ticket; the full STRIDE model is a later ticket | JOONETM-504 |
| Audit log tamper resistance against a database administrator | unknown; not verified in this ADR | no ticket yet; to be raised |
