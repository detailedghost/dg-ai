# One dg.db holds config, credentials and state, with field encryption and an age post-quantum key

Status: Accepted (implemented in part: spec 033 slices 1 to 10)
Date: 2026-12-12
Topic: Security
Level: technical
Changed in part 2026-12-20: age is a linked library and no age program runs (the contract, the supply of age and the key reads); see [ADR 0073](0073-dg-links-age-libraries-and-runs-no-age-program.md).

This record is Accepted from slice 10 of `.agents/spec/033_single_dg_db/plan.md`. What is implemented: the dg.db core, the age key and data key,
`dg backup`, the C# read side of dg.db, a pinned age in CI, the `cred_` tables in both runtimes, and the credential move behind the gate
`DG_DB_MIGRATE` or `[db] migrate` (default off). What is planned and not implemented: the `pw_`, `stat_`, `memory_`, `phone_` and `daemon_`
tables, the `[age]` mirror in `config.toml`, the installers that ship age, and `dg clean --legacy`. See Sequencing and Rollout.

It builds on [ADR 0005](0005-field-encryption.md) (field encryption), [ADR 0025](0025-per-os-layout.md) and [ADR 0036](0036-one-layout-module.md)
(the layout), and [ADR 0058](0058-dg-moves-to-c-nativeaot-in-stages.md) (the C# port). It changes [ADR 0006](0006-credential-store.md) in part: on a
migrated home the credentials live in `cred_` tables of dg.db. It will supersede in part [ADR 0003](0003-storage-by-writer.md) and
[ADR 0066](0066-the-stat-ledger-is-one-sqlite-file-per-user.md) (one file instead of one per store) as their domains move, and it extends ADR 0005
(same envelope, new key source). Until a domain moves, its older record stays as it is.

## Context

- State is spread over many files and two roots. `daemon.db`, `credentials.db`, `phone.db`, `stat.db` and `memory.db` are five SQLite files.
  `pw` keeps named storage states as loose `states/*.json` files. ADR 0036 moves the legacy `~/.dg` into the per-OS roots one entry at a time,
  and blocks an entry whose live writer has no stop hook (Windows never stops a daemon). A host that ran before it can still be split.
- Cold copies are plaintext. Hosts copy `phone.db` on a timer and tar the state folders. `phone.db` holds message text and invite secrets
  in the clear, and `keys.nsec` too when no daemon session stored the key. The `.pre-toml` backups keep the old files as they were, so the backup of the
  inbox file still holds the plaintext `clientSecret` values after they move to the credential store ([config.md](../config.md)).
- The data key of ADR 0005 is wrapped by a key-encryption key. Where there is no OS keychain, that key sits in `<state>/daemon/key`, mode 0600.
- AES-256-GCM is already safe against a quantum attacker (Grover leaves about 128 bits). The exposed spots are key files and copies that leave
  the machine, and the Nostr transport ([ADR 0034](0034-phone-image-messages.md), finding 9), which this record cannot change.
- The C# port is moving the daemon, its crypto and its store (`feature/native_daemon`, spec 032) and has moved the phone listener.
  Anything new must be readable by both runtimes, and must not edit what that port is moving.

## Decision

One standard SQLite file, `<state>/dg.db`, with field-level AES-256-GCM. No engine swap, no custom SQLite build: Bun uses `bun:sqlite`
and C# uses `Microsoft.Data.Sqlite`, as they do today.

**How a process connects.** There is no database password and none in `config.toml`. The path comes from `resolveDgPaths`
(`<state>/dg.db`, or `$DG_HOME/state/dg.db`). Opening the file needs nothing. Reading an encrypted field needs the data key (DEK):

1. The process asks the identity store for the age identity: `DG_AGE_IDENTITY` (a path to a post-quantum identity file), else the
   OS keychain (service `dg-server`), else `<state>/identity.agekey`.
2. It unwraps `core_meta.dek_wrapped` with `age -d`, with the identity on stdin. The DEK stays in memory.
3. Each field is an ADR 0005 envelope: AES-256-GCM, 12-byte IV, 16-byte tag, and the AAD `{"d": domain, "s": session, "r": row, "v": version}`.

**The age key.** Install (and `dg backup init`, which is idempotent) runs `age-keygen -pq` and requires age 1.4.0 or later.

- The public recipient (`age1pq1...`) goes in `<config>/age-recipients.txt`, the `age -R` file format, never in the state folder. Only
  `age1pq1` lines are accepted; a legacy `age1...` line is refused. A second line is a recovery or off-host recipient.
- The private identity (`AGE-SECRET-KEY-PQ-...`) goes in the OS keychain: macOS Keychain, Linux Secret Service through `secret-tool`, and
  Windows DPAPI at `<state>/identity.dpapi`. With no keychain it goes in `<state>/identity.agekey`: mode 0600 in a 0700 folder, mode-checked
  on every read, never overwritten. The identity never goes in the config folder.
- If a recipient exists but its identity is missing, install stops. It never invents a new identity, because the DEK is wrapped to the old one.
- The DEK is 32 random bytes, wrapped to every recipient and stored in `core_meta`. Two racing first runs agree on the first writer.
  When a recipient is added to the recipients file, the next `dg backup init` wraps the stored DEK to every current recipient again, so a
  recovery recipient added later can open it. Init refuses to make a new identity when dg.db already holds a wrapped DEK.

**Concurrency.** `PRAGMA journal_mode = WAL`, `busy_timeout = 5000`, and short `BEGIN IMMEDIATE` writes. A write transaction is never held
across network I/O or a crypto call. Large blobs and backups stay outside the file as `.age` files, so WAL checkpoints stay small. The file
is created mode 0600 in a 0700 folder.

**Tables.** One owner program per prefix. Another program reads a prefix only through its owner (the daemon API or a grant), never by SQL.

| Prefix | Holds | Owner | Encrypted fields |
| --- | --- | --- | --- |
| `core_meta`, `schema_migrations` | key and value rows, one version per domain, the wrapped DEK | every dg process, at open | the DEK is age-wrapped |
| `config_*` | settings that dg writes itself: daemon settings, install markers, job source state | daemon and installer | secret refs only |
| `daemon_*` | sessions, messages, progress, assets, agent messages, jobs, feed, overwatch, inbox profiles, auth caches | daemon | bodies, progress, caches |
| `cred_*` | credentials, their metadata, service grants (token hashes) | daemon | every credential value |
| `phone_*` | keys, contacts, invites, messages, threads, outbox, vault items, roster | phone listener and `dg agent phone` | message text, invite secrets |
| `stat_*` | sessions, items, deps, events | `dg stat` and the hooks | none |
| `memory_*` | entries and the full-text index | `dg memory` through the daemon | none, see Open questions |
| `pw_*` | named storage states | `dg pw` | the whole state, as one envelope |

- `phone_keys` holds no `nsec`. It holds a reference into `cred_*`, and migration refuses to finish while any `in_store=0` row remains.
- `config.toml` stays a file. People edit it, the C# front door reads it without opening any database (its startup budgets in `native/budgets`
  depend on that), and `Dg.Config` is parity-tested against it. The recipient will be mirrored there as `[age] recipient` in slice 5, with the
  `Dg.Config` change, because adding a section edits the parser the C# port mirrors. Until then `<config>/age-recipients.txt` is the source.
- `dg track` ([ADR 0068](0068-dg-track-polls-status-pages-with-no-ai.md)) holds no secrets and stays `track.json`.

**Backups.** `dg backup init|create|list|verify|prune|restore` writes `<state>/backup/<name>-<UTC>.db.age`. `create` takes a consistent copy with
`VACUUM INTO` in a private temp folder, encrypts it with the `age` binary, and links the result into place. `verify` checks the age header
and size, and with `--full` also decrypts and runs `integrity_check`. `prune` keeps the newest N per store (default 14), never the last copy.
`restore` writes to a new path only, never over an existing file or a live store. Backups need only the public recipient, so a host can encrypt
to a recipient whose identity is held off the host.

**What age does not cover.** Live browser profiles and `signal-cli` data stay plain folders while they run; `age` applies to stopped,
cold snapshots only. The Nostr transport stays `secp256k1`. SQLite itself is not encrypted: table and column names, row ids, times and the
full-text index stay readable in the live file. Only the field envelopes are ciphertext.

**Sequencing with the C# port.** The C# daemon port merged ([ADR 0070](0070-the-daemon-runs-native.md)). Slices 1 to 3 added
`pkg/dg-daemon/src/dgdb/**`, `pkg/common/data/dg-db-schema-v1.sql`, a `backup` command and tests. Slices 4 to 10 add the dg.db path to both
path resolvers, the C# read side in `native/src/Dg.Daemon/DgDb/**` (open, domain guard, key read) and the `cred_` tables in both runtimes behind a
migration gate. Key making, wrap, backup and data migration stay in TypeScript. The plan is
`.agents/spec/033_single_dg_db/plan.md`. The slice numbers in the sections below are those of the first plan; the plan holds the current numbering.

The contract is language neutral:

- The schema is plain SQL in `pkg/common/data/`, the way `daemon-schema-v16.sql` is. The TypeScript code runs its own constant, and a spec keeps that
  constant equal to the file;
  C# reads the same file. It uses `STRICT` and `WITHOUT ROWID`, which both runtimes' SQLite already supports (the phone database uses `STRICT`).
- The field envelope and its AAD are the ones in `envelope.ts` and `Aad.cs`, so the C# `CipherBox` reads dg.db fields unchanged.
- age is a child process with a fixed argument contract, in both runtimes; no library is linked, so NativeAOT size budgets are untouched.
- The keychain service, the account naming and the DPAPI backend are the existing ones, with the account suffix `:age-identity`.
  `identity.ts` imports them read-only from `pkg/dg-daemon/src/crypto`. That import is the one link to code the C# daemon port moves; when the
  port lands, the import is repointed. Nothing in `src/crypto` changes here.
- dg.db records versions per domain in `schema_migrations` and never sets `PRAGMA user_version`, so the C# `DaemonDb` guard on `user_version`
  does not apply to it. `dg.db` joins `resolveDgPaths` in `dg-paths.ts` and the C# `DgPaths` in slice 4, not before.
- Slice 4 keeps the data key that dg.db creates and re-encrypts each migrated field under it. It does not adopt the data keys of `daemon.db`
  or `credentials.db`; those stores stay until the migration has verified the copy. The AAD stays the ADR 0005 form; for `cred_*`, `phone_*`
  and `pw_*`, its `s` and `r` fields name the table and the row key.
- Slice 4 adds parity fixtures under `pkg/common/fixtures/dgdb/` and a `Dg.Parity.Tests` case, so a TypeScript write is read back by C# and
  the other way round.

**Migration and cleanup (slices 5 and 6).** Four phases, each with a gate:

1. Prerequisite: age 1.4.0 or later is found, a key exists, a recovery recipient is offered, and a test file round-trips.
2. Resolve the split: stop the daemon and the phone listener through the owner hooks of ADR 0036, resolve each `~/.dg` symlink
   to its real folder, and copy into the canonical roots.
3. Move each store into dg.db and check it: row counts, `integrity_check`, and a decrypt of one row per encrypted table. Move `keys.nsec` into
   `cred_*`, the `pw` states into `pw_*`, and the plaintext rolling copies into `.db.age` backups.
4. Archive and remove. `dg clean --legacy` writes one `.tar.age` of the leftovers, checks that it decrypts and lists, waits a set window,
   and only then removes them: `~/.dg/bin.bak-*`, `~/.dg/data/{agents,dg-ai-extension-chrome,lib.bak-*}`, `~/.dg/phone-friend.{bak-*,migrated}`,
   stale `phone*` copies, `pre-migration-v*.db`, the `.pre-toml` backups (the inbox one holds a client secret), the plaintext rolling backups,
   and `<state>/daemon/key` once no database needs it. It never touches a live browser profile, `signal-cli` data, or a store that
   failed its check. Until phase 4 every step can be undone by hand.

## Rollout

The human answered these on 2026-12-16. They hold for the credential move of spec 033.

- **Gate.** `DG_DB_MIGRATE` (the env var wins) and `[db] migrate` in `config.toml`, default off. The gate decides only whether the migrator runs.
  The home state picks the store: `core_meta.cred_live = 1` means the `cred_` tables of dg.db, and the env does not. There is never a dual write.
- **Both paths stay live.** Both runtimes keep the `credentials.db` path and add the `cred_` path. The Bun daemon reads and writes dg.db on a
  migrated home ([ADR 0070](0070-the-daemon-runs-native.md) keeps its rule). A host with no age 1.4.0 skips the migration and stays on `credentials.db`.
- **Where it runs.** The Bun one-shot `dg daemon __prestart` migrates, under the install lock and only when no daemon holds the state folder.
  C# never migrates. It only asks for the one-shot when the gate is on and either `cred_live` is not 1 or the old `credentials.db` of a live home has no fence.
- **The fence.** After a verified copy, the old file gets `PRAGMA user_version` set to its old version plus 1000. Both runtimes refuse it with
  the forward-only text, and so does a release that knows nothing of dg.db. A rollback is a manual runbook procedure, because
  [ADR 0036](0036-one-layout-module.md) and this record allow no rollback command. Credentials written after the cutover are lost by it.
- **Recovery recipient.** The migration goes on with the one recipient, prints one line on how to add a recovery recipient, and `dg doctor` warns
  until a second recipient exists.
- **Supply of age.** A pinned, checksummed age 1.4.0 runs in CI. The installers ship it in a later PR, with the flip of the gate default.
- **Key reads.** After a migration each daemon start needs age and the identity, in both runtimes. A failure exits 1 with one line. It never reads
  old data and never opens the native breaker.

## Consequences

- **Good:** one file to back up, move and check. One key story. Cold copies are ciphertext, with a recovery recipient. The plaintext key
  fallback goes away, and `phone.db` secrets stop being plaintext.
- **Good:** nothing here needs a custom SQLite build, so Bun and NativeAOT keep their current drivers and budgets.
- **Bad:** one file means one WAL and one set of writers. A slow writer delays the others by up to the busy timeout. Per-prefix owners and
  short transactions are the control, and the domain tables are an ordinary split point if that is not enough.
- **Bad:** the local boundary is unchanged. On a host with no keychain a 0600 identity file protects against a copied file, not against a
  process of the same user, exactly as `<state>/daemon/key` did. Wrapping the DEK to a post-quantum recipient adds no strength locally, because
  AES-256 is already safe. What it adds is one key format, more than one recipient, and a safe off-host copy.
- **Bad:** the live file leaks structure (names, ids, times, search terms), and a full-text index cannot be encrypted by field.
- **Bad:** the DEK has no rotation yet. A rotation re-encrypts every field in one transaction per domain; it is not in slices 1 to 3.
- **Bad:** a lost identity with no recovery recipient makes every field and every backup unreadable. Install offers the recovery recipient.
- **Neutral:** the tests use a fake age for logic and a real age binary when one is on PATH or in `DG_AGE_DIR`. CI installs a pinned age 1.4.0 on linux-x64.

## Diagram

```mermaid
flowchart TD
    I["install / dg backup init"] -->|"age-keygen -pq"| K{"keychain?"}
    K -->|yes| KC["OS keychain: dg-server, account :age-identity"]
    K -->|no| KF["state/identity.agekey, 0600 in 0700"]
    I --> R["config/age-recipients.txt: age1pq1, public"]
    P["dg process: daemon, phone, stat, pw"] -->|"open by path"| DB[("state/dg.db: WAL, busy_timeout 5000")]
    P -->|"identity on stdin"| A["age -d"]
    DB -->|"core_meta.dek_wrapped"| A
    A -->|"DEK in memory"| E["AES-256-GCM field envelopes"]
    E --> DB
    B["dg backup create"] -->|"VACUUM INTO, then age -e -R"| BK["state/backup/*.db.age"]
    R --> B
    CS["C# port: Dg.Daemon, Dg.Phone"] -->|"same SQL file, same envelope, age by process"| DB
```

## Other options

- **Turso Database** (`tursodatabase/turso`) with native page encryption. At the time of writing it is 0.9.0-pre.9, and its docs mark
  encryption, multi-process access and full-text search experimental. Multi-process WAL is not available on Windows, its full text is a
  Tantivy port rather than FTS5, and it has no key rotation. Reconsider it when encryption leaves experimental; the `openDgDb` seam keeps
  that swap in one place.
- **SQLCipher or SQLite3MC.** Whole-file encryption, but each needs a custom native SQLite in both `bun:sqlite` and `Microsoft.Data.Sqlite`.
  That is a build and budget cost in the C# port, and a new native dependency in every release.
- **An age-encrypted SQLite file opened from RAM or tmpfs while running.** The plaintext file and the identity are both on the host while it
  runs, so it protects less than it seems, and a crash between write-backs loses data.
- **Other engines** (SurrealDB, DuckDB, PGlite). Each is a different engine from the SQLite that both runtimes already ship, so each would
  add a second storage stack to Bun and to the C# port. None was evaluated beyond that.
- **One file per domain.** It would keep each owner on its own file, but it loses one backup, one key story and cross-domain transactions. It
  stays available later, because every table already has a prefix and an owner.
- **Keep the keychain key (ADR 0005) and add age only for backups.** Smaller, but it leaves five files, a plaintext `phone.db` and no
  recovery recipient.

## References

- [pkg/common/data/dg-db-schema-v1.sql](../../pkg/common/data/dg-db-schema-v1.sql)
- [pkg/dg-daemon/src/dgdb/db.ts](../../pkg/dg-daemon/src/dgdb/db.ts)
- [pkg/dg-daemon/src/dgdb/age.ts](../../pkg/dg-daemon/src/dgdb/age.ts)
- [pkg/dg-daemon/src/dgdb/identity.ts](../../pkg/dg-daemon/src/dgdb/identity.ts)
- [pkg/dg-daemon/src/dgdb/dek.ts](../../pkg/dg-daemon/src/dgdb/dek.ts)
- [pkg/dg-daemon/src/dgdb/backup.ts](../../pkg/dg-daemon/src/dgdb/backup.ts)
- [pkg/dg-daemon/src/crypto/envelope.ts](../../pkg/dg-daemon/src/crypto/envelope.ts)
- `.agents/spec/033_single_dg_db/plan.md`
- [age 1.4.0 release notes](https://github.com/FiloSottile/age/releases/tag/v1.4.0)

## Open questions

1. **Recovery recipient.** Answered 2026-12-16: the migration goes on with one recipient, prints one line on how to add a recovery recipient to
   `<config>/age-recipients.txt`, and `dg doctor` warns until there is a second one.
2. **Headless hosts.** Keep `<state>/identity.agekey` (0600) as the fallback. Hardware-plugin identities (`AGE-PLUGIN-...`) are refused for now,
   because they are not post-quantum and `age-keygen -y` cannot read them. Should a later slice support them? Recommended: no, unless Dante wants
   hardware keys.
3. **`memory_*` full text.** Keep FTS5 plaintext inside the live file so search works, as `memory.db` is today, or leave the index out and
   search by scan? Recommended: keep it, and say so in `dg doctor`.
4. **Phone text.** Encrypt `phone_messages.text` with the field envelope in slice 4, or defer? Recommended: invite secrets in slice 4, message
   text after a measurement of its read paths.
5. **Backup retention.** The default is the newest 14 per store. Is that right for an hourly timer, or should it be 24 hourly and 14 daily?
6. **Recipient in `config.toml`.** The recipient is in `<config>/age-recipients.txt` until slice 5 mirrors it as `[age] recipient`, with the
   `Dg.Config` parity change. Is that order right?
7. **Should human-edited `config.toml` ever move into dg.db?** Recommended: no, for the front-door budget and for hand editing.
8. **`pw` and the phone listener unwrap the DEK themselves** (a short `age` child process, same user) rather than ask the daemon. Is that
   acceptable, or must every secret read go through the daemon and its grants?
9. **age on PATH.** Answered 2026-12-16: CI installs a pinned, checksummed age (spec 033 slice 5). The installers ship it in a later PR.
10. **`dg track`.** Stay `track.json`, or join dg.db as `track_*` later?
