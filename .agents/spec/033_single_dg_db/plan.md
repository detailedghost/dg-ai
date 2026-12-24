---
feature: "One dg.db with field encryption and an age post-quantum key"
feature_snake_case: single_dg_db
date: "2026-12-12"
version: "1.0"
status: in-progress
current_slice: 3
pr_strategy: single
slices:
  - id: 1
    name: "dg-db-core"
    depends_on: []
    files: ["pkg/dg-daemon/src/dgdb/db.ts", "pkg/common/data/dg-db-schema-v1.sql", "pkg/dg-daemon/__tests__/dgdb/db.spec.ts"]
  - id: 2
    name: "age-keys-and-dek"
    depends_on: [1]
    files: ["pkg/dg-daemon/src/dgdb/age.ts", "pkg/dg-daemon/src/dgdb/identity.ts", "pkg/dg-daemon/src/dgdb/dek.ts", "pkg/dg-daemon/__tests__/dgdb/**"]
  - id: 3
    name: "dg-backup"
    depends_on: [2]
    files: ["pkg/dg-daemon/src/dgdb/backup.ts", "pkg/skills-cli/src/commands/backup.ts", "pkg/skills-cli/src/backup/**", "pkg/skills-cli/src/register-all.ts", "pkg/skills-cli/__tests__/backup*.spec.ts"]
  - id: 4
    name: "dgdb-paths-native-open"
    depends_on: [1, 2, 3]
    files: ["pkg/common/src/node/dg-paths.ts", "pkg/common/__tests__/dg-paths*.spec.ts", "pkg/common/__tests__/dgdb-fixtures.spec.ts", "pkg/dg-daemon/src/dgdb/db.ts", "pkg/dg-daemon/src/dgdb/identity.ts", "pkg/dg-daemon/__tests__/dgdb/db*.spec.ts", "native/src/Dg.Core/Paths/DgPaths.cs", "native/tests/Dg.Core.Tests/Paths/**", "native/tests/Dg.Core.Tests/Config/fixtures/**", "native/src/Dg.Daemon/DgDb/**", "native/tests/Dg.Daemon.Tests/DgDb/**", "scripts/dgdb-fixtures.ts", "pkg/common/fixtures/dgdb/**", "docs/adr/0071-*.md", ".agents/decisions/0071-*.md"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: medium
      qa: [dg:qa-code, dg:dba]
  - id: 5
    name: "age-ci-pin"
    depends_on: [4]
    files: ["scripts/pin-age.ts", ".github/workflows/age-pin.yml", ".github/workflows/native.yml", ".github/workflows/dg-daemon-blt.yml", "pkg/dg-daemon/__tests__/dgdb/real-age.spec.ts", "pkg/skills-test/__tests__/age-pin.spec.ts"]
    agents:
      primary: dg:devops
      confidence: high
      complexity: low
      qa: [dg:qa-devops, dg:security]
  - id: 6
    name: "native-age-unwrap"
    depends_on: [5]
    files: ["native/src/Dg.Daemon/DgDb/**", "native/tests/Dg.Daemon.Tests/DgDb/**", "native/tests/Dg.Parity.Tests/Daemon/DgDb*.cs", "scripts/dgdb-fixtures.ts", "scripts/dgdb-parity-home.ts", "pkg/common/fixtures/dgdb/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      effort: xhigh
      qa: [dg:security]
  - id: 7
    name: "backup-source-paths"
    depends_on: [3]
    files: ["pkg/dg-daemon/src/dgdb/backup.ts", "pkg/dg-daemon/__tests__/dgdb/backup*.spec.ts", "pkg/skills-cli/__tests__/backup*.spec.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: low
      qa: [dg:qa-code]
  - id: 8
    name: "cred-tables-bun"
    depends_on: [6]
    files: ["pkg/common/data/dg-db-cred-v1.sql", "pkg/dg-daemon/src/dgdb/domains/cred.ts", "pkg/dg-daemon/src/dgdb/dek.ts", "pkg/dg-daemon/src/dgdb/index.ts", "pkg/dg-daemon/src/store/credentials-store.ts", "pkg/dg-daemon/__tests__/store/credentials-store*.spec.ts", "pkg/dg-daemon/__tests__/dgdb/cred*.spec.ts", "pkg/dg-daemon/__tests__/dgdb/dek*.spec.ts", "scripts/dgdb-fixtures.ts", "pkg/common/fixtures/dgdb/**"]
    agents:
      primary: dg:js
      confidence: high
      complexity: medium
      qa: [dg:security, dg:dba]
  - id: 9
    name: "cred-tables-native"
    depends_on: [8]
    files: ["native/src/Dg.Daemon/Store/CredentialsDb*.cs", "native/src/Dg.Daemon/DgDb/**", "native/src/Dg.Daemon/Serve/**", "native/src/Dg.Daemon/Gate/Breaker*.cs", "native/tests/Dg.Daemon.Tests/Store/**", "native/tests/Dg.Daemon.Tests/Credentials/**", "native/tests/Dg.Daemon.Tests/Serve/**", "native/tests/Dg.Daemon.Tests/Gate/**", "native/tests/Dg.Parity.Tests/Daemon/**", "pkg/dg-daemon/__tests__/native/credentials-*.ts", "scripts/dgdb-parity-home.ts"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      effort: xhigh
      qa: [dg:security, dg:qa-perf]
  - id: 10
    name: "cred-migrate"
    depends_on: [7, 9]
    files: ["pkg/dg-daemon/src/dgdb/migrate/**", "pkg/dg-daemon/src/prestart.ts", "pkg/dg-daemon/__tests__/prestart*.spec.ts", "pkg/dg-daemon/__tests__/dgdb/migrate*.spec.ts", "pkg/dg-daemon/__tests__/fixtures/legacy-homes/**", "pkg/common/src/node/dg-toml.ts", "pkg/common/__tests__/dg-toml*.spec.ts", "native/src/Dg.Core/Config/**", "native/src/Dg.Config/**", "native/tests/Dg.Core.Tests/Config/**", "native/tests/Dg.Config.Tests/**", "native/src/Dg.Daemon/Gate/**", "native/tests/Dg.Daemon.Tests/Gate/**", "native/tests/Dg.Parity.Tests/Daemon/**", "pkg/skills-cli/src/backup/doctor.ts", "pkg/skills-cli/__tests__/backup-doctor*.spec.ts", "pkg/dg-daemon/__tests__/native-parity.json", "scripts/native-daemon-parity.ts", "docs/config.md", "docs/runbooks/dg-db.md", "docs/runbooks/INDEX.md", "docs/adr/0071-*.md", "docs/adr/0006-credential-store.md", "docs/adr/toc.md", ".agents/decisions/0071-*.md", ".agents/decisions/README.md", "pkg/skills-test/__tests__/config-docs.spec.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: high
      effort: xhigh
      qa: [dg:security, dg:dba]
---

# One dg.db with field encryption and an age post-quantum key

## Purpose
Keep config, credentials and state in one standard SQLite file, <state>/dg.db, with field-level AES-256-GCM. A random data key is wrapped to an age post-quantum recipient (age1pq1). The age identity lives in the OS keychain or a 0600 file. dg backup writes cold .age copies. The on-disk contract (SQL, envelope, key files) is language-neutral so the C# port reads it unchanged.

## Scope
### Included
- dg.db with core_meta and per-domain schema_migrations; WAL, busy_timeout 5000, short BEGIN IMMEDIATE
- age >= 1.4.0 key provisioning: recipients file in the config root, identity in keychain or 0600 file, DG_AGE_IDENTITY override
- data key (DEK) wrapped to the age recipient and stored in core_meta
- dg backup create, list, verify, prune and restore of cold .db.age copies
- Slices 4 to 10 (one PR): the C# read side of dg.db (open, domain guard, identity read, DEK unwrap through `age -d`), a pinned age in CI, and the `cred_` tables in both runtimes behind the migration gate `DG_DB_MIGRATE` / `[db] migrate` (default off)
- Later PRs (outlines in the section Later PRs, each with its own bundle): pinned age in the installers and the gate flip, then `pw_`, `stat_`, `memory_`, `phone_`, `daemon_`, the `[age]` mirror and the legacy cleanup
### Excluded
- Any change to the `daemon.db` v16 schema, its snapshot or the `DaemonDb` version guard
- Key making, wrap, rewrap, backup and data migration in C#; these stay in TypeScript
- The `config_*` prefix of ADR 0071
- Live browser profiles and signal-cli data (stay plain folders while running)
- The Nostr phone transport (secp256k1, ADR 0034 finding 9)
- A change to any legacy file on a host while the gate is off; the removal of any legacy file (a later PR)

### Slice 1 — dg-db-core

#### Engineering
- [x] dgDbPath(paths) = <stateDir>/dg.db; no edit to dg-paths.ts
- [x] openDgDb applies applyConnectionPragmas (WAL, busy_timeout 5000) and creates core_meta and schema_migrations from the TypeScript constant
      CORE_SCHEMA_SQL, which a spec keeps equal to the .sql file
- [x] migrateDomain(db, domain, steps) is forward-only per domain and runs each step in BEGIN IMMEDIATE
- [x] core_meta get and put helpers

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [x] openDgDb(path) returns a WAL database with busy_timeout 5000; the file is mode 0600
- [x] migrateDomain applies steps once, in order, and rolls a failed step back
- [x] a domain newer than the binary throws DgDbForwardOnlyError and changes no row
- [x] the TypeScript schema constant is the same text as the .sql file (a spec compares them)

#### Acceptance Criteria
- [x] Given an empty state folder, when openDgDb runs twice, then one file exists and both runs succeed
- [x] Given two processes writing at once, then neither fails inside busy_timeout

### Slice 2 — age-keys-and-dek

#### Engineering
- [x] age.ts runs age and age-keygen from DG_AGE_DIR or PATH by child process (not pinned), with a 30 second kill timeout, secrets on stdin and stdout
      only; requires age >= 1.4.0 and an age1pq1 recipient
- [x] identity.ts stores the identity: DG_AGE_IDENTITY, then keychain (service dg-server), then a 0600 file in a 0700 folder; mode-checked on every read
- [x] recipients file <config>/age-recipients.txt (public, age -R format); no config.toml parser change in this slice
- [x] dek.ts creates a random 32-byte data key, wraps it to every recipient, stores it in core_meta, and unwraps it in memory
- [x] fields will use the existing envelope format and AAD of ADR 0005 unchanged; slices 1 to 3 do not import envelope.ts, they only wrap and unwrap
      the data key

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [x] generate returns an age1pq1 recipient and an AGE-SECRET-KEY-PQ identity; a legacy age1 recipient is refused
- [x] wrap then unwrap returns the same 32 bytes; a wrong identity fails
- [x] the identity file with mode other than 0600 is refused
- [x] C# interop is by the age argument contract and the unchanged envelope; parity fixtures arrive in slice 4 (no identity-shaped secret is committed)

#### Acceptance Criteria
- [x] Given no key, when ensure runs on a host without a keychain, then recipients file and a 0600 identity exist and the DEK is wrapped in core_meta
- [x] Given a second run, then nothing changes

### Slice 3 — dg-backup

#### Engineering
- [x] create: SQLite VACUUM INTO a 0700 temp folder, age to the recipients, write <state>/backup/<name>-<UTC>.db.age by rename; delete the temp copy
- [x] list, verify (age header and size; full decrypt and integrity_check when an identity is given), prune (keep N per name), restore (to a new --out path only, never over a live file)
- [x] sets: dg.db plus any legacy store file that still exists

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [x] create refuses with no recipient; output never holds the plaintext magic 'SQLite format 3'
- [x] prune keeps the newest N per name and never the only copy
- [x] restore refuses an existing --out

#### Acceptance Criteria
- [x] Given dg.db and a recipient, when backup create runs, then one .db.age file exists and restore with the identity gives a database that passes integrity_check

### Slice 4 — dgdb-paths-native-open

Add the dg.db path to both path resolvers and give C# a read-only open with a per-domain version guard. This slice moves no data and reads no secret. It proves that C# opens a file that TypeScript made.

#### Engineering
- [x] `resolveDgPaths` returns `dgDbPath` = `<stateDir>/dg.db`; `dgDbPath(paths)` in `dgdb/db.ts` returns the same value
- [x] C# `DgPaths.DgDbPath` = `<StateDir>/dg.db`; regenerate `paths.expected.json` with `native/tests/Dg.Core.Tests/Config/fixtures/generate.ts`
- [x] `native/src/Dg.Daemon/DgDb/DgDb.cs`: `Open(path, domains)` opens read-write with no create, then applies `busy_timeout = 5000`, WAL with the SQLITE_BUSY retry, `synchronous = NORMAL` and `foreign_keys = ON`
- [x] `DgDb.Open` outcomes are sealed records: `DgDbAbsent` (no file, or no `core_meta` table) and `DgDbOpened`
- [x] `DgDb.Open` throws `DgDbForwardOnlyException` when a domain row is above the supported version
- [x] `DgDb` reads `schema_migrations` and `core_meta` only; C# never creates dg.db, never runs the core schema and never writes these two tables
- [x] `DgDb.Open` refuses a path that is not a regular file and sets mode 0600 on POSIX
- [x] `DgDb.ReadMeta(key)` returns a blob, a text or null; a `dek_wrapped` value that is not a blob is an error
- [x] `scripts/dgdb-fixtures.ts [--check]` writes `pkg/common/fixtures/dgdb/core.json`: the `sqlite_master` rows of a TypeScript-made dg.db in rowid order, the pragma values and the forward-only cases
- [x] `pkg/common/__tests__/dgdb-fixtures.spec.ts` runs `scripts/dgdb-fixtures.ts --check`
- [x] Delete the wrong comment in `pkg/dg-daemon/src/dgdb/identity.ts` (lines 4 to 5); the import of `../crypto/keychain-backends` stays
- [x] Remove the `native/**` edit ban from `.agents/decisions/0071-*.md` and add `native/src/Dg.Daemon/DgDb/**` to its `covers` list
- [x] Update the Sequencing paragraph of `docs/adr/0071-*.md`: the port merged (ADR 0070); link this plan; the status stays Proposed until slice 10
- [x] Spec 027 and 032 rules hold: sealed records, no reflection, no `System.Text.RegularExpressions` in Dg.Daemon, zero IL and trim warnings

#### Testing Criteria
##### Contracts
- [x] Input: a path. Output: `DgDbOpened` with `journal_mode` = `wal` and `busy_timeout` = 5000
- [x] A missing file gives `DgDbAbsent` and creates no file, no `-wal` and no `-shm`
- [x] A domain at version 2 with a supported version 1 throws with the text `dg.db domain "cred" is at version 2, newer than this build supports (1); upgrade dg`
- [x] C# reads every `sqlite_master` row of the fixture database and the rows equal `core.json`
- [x] Each case of `paths.cases.json` gives the same `dgDbPath` in TypeScript and C#, with `DG_HOME` set and unset, on linux, darwin and win32
- [x] `bun scripts/dgdb-fixtures.ts --check` exits 1 when `CORE_SCHEMA_SQL` changes and the fixture does not
##### Edge cases
- [x] A dg.db with no `core_meta` table gives `DgDbAbsent`
- [x] A second process that holds a write lock makes `Open` wait up to 5000 ms and then fail with the SQLite busy text
- [x] A directory or a FIFO at the path is refused without a block

#### Acceptance Criteria
- [x] Given a dg.db that `openDgDb` made, when C# opens it, then both runtimes read the same `schema_migrations` rows
- [x] Given this slice, when the daemon runs, then no daemon behavior changes (the new code has no caller in serve yet)

### Slice 5 — age-ci-pin

Install a pinned, checksummed age 1.4.0 in CI so the real-age tests gate. Reuse the wormhole pin pattern (`scripts/pin-wormhole.ts`, `wormhole-pin.yml`). The installers do not change here.

#### Engineering
- [x] `scripts/pin-age.ts` holds one pin row for each CI platform: version, asset name and SHA-256 (read the age 1.4.0 release page; this plan did not verify the asset names)
- [x] `scripts/pin-age.ts --check` downloads each asset and compares it with the pin table
- [x] `scripts/pin-age.ts --install <dir>` places `age` and `age-keygen` in `<dir>` only after the checksum passes
- [x] `.github/workflows/age-pin.yml` runs `--check` when the pin table or the workflow changes
- [x] `native.yml` (linux-x64 leg) and `dg-daemon-blt.yml` run `--install`, set `DG_AGE_DIR` and set `DG_REQUIRE_AGE=1`
- [x] `pkg/dg-daemon/__tests__/dgdb/real-age.spec.ts` fails, and does not skip, when `DG_REQUIRE_AGE=1` and no age 1.4.0 or later is found

#### Testing Criteria
##### Contracts
- [x] Input: a pin row. Output: two executable files from an archive whose SHA-256 equals the pin
- [x] A changed byte in the archive makes `--install` exit 1 and place no file
- [x] With `DG_REQUIRE_AGE=1` and no age, the real-age spec exits non-zero with a line that names age 1.4.0
- [x] With `DG_REQUIRE_AGE` unset and no age, the real-age spec skips as it does today

#### Acceptance Criteria
- [x] Given a pull request, when CI runs, then `real-age.spec.ts` runs against a real age on linux-x64

### Slice 6 — native-age-unwrap

Give C# the identity read and the DEK unwrap, with the argument contract of `age.ts`, `identity.ts` and `dek.ts`. C# makes no key and wraps nothing. A real-age round trip proves the contract with a key made at test time.

#### Engineering
- [x] `AgeRunner` resolves `age` from `DG_AGE_DIR` (absolute folder, regular file), else through `ExecutableLookup.Which` on PATH; it never starts a bare program name
- [x] `AgeRunner` runs through `ProcessLauncher.Capture` with a 30 s limit; a positive finite `DG_AGE_TIMEOUT_MS` overrides the limit
- [x] `AgeRunner` is behind an `IAgeRunner` seam; tests inject a fake
- [x] `AgeIdentityReader` reads in this order: the `DG_AGE_IDENTITY` file, the keychain, `<state>/identity.agekey`
- [x] Keychain: service `dg-server`, account `KeychainAccounts.For(stateDir, home)` plus `:age-identity`, through `GuardedBackend`; Windows uses `DpapiBackend` at `<state>/identity.dpapi`; the stored value is base64 of the UTF-8 identity line
- [x] The keychain backend is built only when `DG_AGE_IDENTITY` is unset, so a test never reaches the real keychain
- [x] An identity file with a mode other than 0600 is refused on POSIX; an `AGE-PLUGIN-` line and a line that is not post-quantum are refused
- [x] With `<state>/identity.in-keychain` present and the keychain unreachable, the read fails and does not fall back to the file
- [x] The post-quantum identity check is a hand scanner with the meaning of `^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]{20,}$`
- [x] `DekUnwrap` writes `core_meta.dek_wrapped` to a 0600 file in a new 0700 temp folder, runs `age -d -i - <file>` with the identity and `\n` on stdin, and removes the folder in a finally block
- [x] `DekUnwrap` accepts exactly 32 bytes of stdout; the identity is a `Secret`; the DEK and the capture buffer are cleared with `CryptographicOperations.ZeroMemory`
- [x] `DekUnwrap.KeyId(dek)` is the first 16 hex characters of HMAC-SHA256 with the key `dg-dek-id-v1`, as `dekId` in `dek.ts`
- [x] Error texts equal the TypeScript texts for: a relative `DG_AGE_DIR`, a missing file in `DG_AGE_DIR`, a program that cannot start, a timeout, a non-zero exit (first stderr line), a wrong key length and each identity refusal
- [x] `scripts/dgdb-fixtures.ts` adds `identity.json`: the error texts and the account names for sample state folders; it holds no identity-shaped literal (tests build the lines from a prefix and a filler)
- [x] `scripts/dgdb-parity-home.ts` makes a home with a real age: `age-keygen -pq`, an identity file and `ensureDek`
- [x] Spec 027 and 032 rules hold: sealed records, no reflection, no `System.Text.RegularExpressions` in Dg.Daemon, zero IL and trim warnings

#### Testing Criteria
##### Contracts
- [x] Input: a dg.db with `dek_wrapped` and an identity. Output: 32 bytes whose `KeyId` equals `core_meta.dek_id`
- [x] The child argv is exactly `-d -i - <file>`; the identity is on stdin; no secret is in argv or env (a recording fake program in `DG_AGE_DIR`)
- [x] Real age: C# unwraps the DEK of a home that TypeScript made, and `KeyId` equals the stored `dek_id` (Dg.Parity.Tests; required when `DG_REQUIRE_AGE=1`)
- [x] A wrong identity fails with `age decrypt failed: <first stderr line>` and returns no bytes
- [x] Each row of `identity.json` gives the TypeScript text
##### Edge cases
- [x] An `age` that never exits is killed after the limit and the temp folder is gone
- [x] A 31-byte and a 33-byte output each fail with `the wrapped data key has the wrong length`
- [x] A file named `age` in the cwd is not run when PATH has none
##### Security
- [x] `ToString` of each record of this slice shows no identity and no key byte
- [x] The temp file is mode 0600 and its folder is mode 0700 while age runs
- [x] NativeAOT publish of Dg.Cli has zero IL and trim warnings

#### Acceptance Criteria
- [x] Given a home set up by `dg backup init` on a host with no keychain, when C# unwraps, then it gets the same DEK as `ensureDek`
- [x] Given the `dg` size case and the `daemon idle` RAM case, when measured, then no budget file changes

### Slice 7 — backup-source-paths

Repair the stat path of `dg backup` (a defect of slice 3). The stat ledger is under the AI state root (`AI_STATE_DIR`, else `<XDG state>/ai`), not under the dg state root.

#### Engineering
- [x] `backupSources` takes the stat ledger from `<stateRoot()>/stat/stat.db` (`stateRoot` of `pkg/common/src/node/scratch-paths.ts`, which creates no folder)
- [x] `restoreBackup` uses the same path in its live-store list
- [x] The pw states stay out of the backup set (they are JSON files, not SQLite; a later PR moves them)

#### Testing Criteria
##### Contracts
- [x] With `AI_STATE_DIR` set to a temp folder that holds `stat/stat.db`, `backup create` writes `stat-<UTC>.db.age`
- [x] `restore --out <AI state>/stat/stat.db` is refused with `is a live store file; restore to a new path`
- [x] A home with no stat ledger gives no stat backup and no error

#### Acceptance Criteria
- [x] Given a host with `~/.local/state/ai/stat/stat.db`, when `dg backup create` runs, then a stat backup exists and passes `verify --full`

### Slice 8 — cred-tables-bun

Add the `cred_` domain to dg.db and a second backend to the Bun `CredentialStore`. The home state picks the backend: `core_meta.cred_live = 1` means dg.db, and every other state means `credentials.db` as today. This slice also writes the golden rows that C# replays in slice 9.

#### Engineering
- [x] `pkg/common/data/dg-db-cred-v1.sql` creates `cred_credentials` and `cred_grants` with the columns and CHECK constraints of `credentials` and `credential_grants` in `credentials.db` v1; there is no `crypto_meta` table
- [x] `dgdb/domains/cred.ts`: domain `cred`, one step at version 1, its SQL constant held equal to the `.sql` file by a spec
- [x] `dgdb/domains/cred.ts`: `credLive(db)` is true only when `core_meta.cred_live` is the integer 1
- [x] `dek.ts`: `readDek(db, run, store)` unwraps a stored DEK and throws when none is stored; it never creates one
- [x] `CredentialStore.open` keeps its signature; it uses the dg.db backend when `credLive` is true and the `credentials.db` backend in every other case
- [x] The dg.db backend seals values with the DEK and the AAD `{d: "credentials.value", s: "cred_credentials", r: <canonical name>, v: 1}`
- [x] The dg.db backend never opens `credentials.db` and never reads `daemon/key` or the `chat-store-kek` keychain entry
- [x] Each write is one short `BEGIN IMMEDIATE`; no age child runs inside a transaction
- [x] On a live home a failed DEK read makes `CredentialStore.open` throw a `DgCliError` with exit code 1 and the text `cannot open the dg.db data key: <reason>`; the daemon prints it as `dg daemon: cannot open the dg.db data key: <reason>`
- [x] `scripts/dgdb-fixtures.ts` adds `cred.json`: a fixed test DEK (hex, marked test-only), injected nonces, the AAD bytes and the expected rows of `set`, `grant` and `delete`

#### Testing Criteria
##### Contracts
- [x] Input: `set(name, value, meta)` on a live home. Output: one `cred_credentials` row whose bytes equal `cred.json` for the fixed DEK and nonce
- [x] `get`, `list`, `delete`, grant create, rotate, verify, list and delete give the same results on both backends (`credentials-store.spec.ts` runs each case for both)
- [x] A ciphertext moved to another row fails with `Unsupported state or unable to authenticate data`
- [x] A home with no `cred_live` never creates dg.db from the credential path
- [x] A live home with no reachable identity fails `open` with `cannot open the dg.db data key: <the IdentityError or AgeError text>` and reads no row of `credentials.db`
##### Edge cases
- [x] `cred_live` stored as the text `"1"` is not live
- [x] A `cred` domain at version 2 throws `DgDbForwardOnlyError`

#### Acceptance Criteria
- [x] Given a live home, when the Bun daemon serves, then `dg credentials set`, `get` and a grant read work and `credentials.db` does not change

### Slice 9 — cred-tables-native

Give the native daemon the same second backend. It replays the slice 8 golden rows and passes a real-age round trip in both directions. The `credentials.db` path stays as it is.

#### Engineering
- [x] `CredentialsDb` gets a second factory over the `DgDb` connection with the table names `cred_credentials` and `cred_grants`; the SQL of the two backends differs only in the table names
- [x] `CredentialsBootstrap.Open` uses the dg.db backend when `cred_live` is the integer 1, else the existing path, unchanged
- [x] The dg.db backend gets its key from `DekUnwrap` (slice 6) and uses the AAD of slice 8 with `v` = 1
- [x] The DEK lives only in the credentials interpreter and is cleared at shutdown
- [x] On a live home an unwrap failure ends serve with exit 1 and the line `dg daemon: cannot open the dg.db data key: <reason>`; serve binds nothing, writes no pid file and does not return NotNative
- [x] That failure removes its start time from `native-starts.json` (`Breaker.Forget`), so it never opens the breaker
- [x] A `cred` or `core` domain above the supported version ends serve with exit 1 and the forward-only text
- [x] The store effect set of `CredentialsDb` does not change; no reducer changes
- [x] Add a `dgdb` mode to `credentials-store-interop.spec.ts`, `credentials-interop-home.ts` and the C# `CredentialsInteropWriterTests`, beside the `file` and `keychain` modes
- [x] Spec 027 and 032 rules hold: sealed records, `Secret` for key and credential values, no reflection, zero IL and trim warnings

#### Testing Criteria
##### Contracts
- [x] For each row of `cred.json`, C# writes the same bytes with the fixed DEK and nonce, and reads the value back
- [x] Real age, `dgdb` interop mode: the native daemon reads a credential that Bun wrote to dg.db, and Bun reads one that the native daemon wrote
- [x] A grant that Bun made verifies in the native daemon, and the reverse
- [x] The credential specs of the `native` parity list pass against a live home with the native binary
- [x] Three starts inside 600 s with an unreachable identity leave the breaker closed; each start exits 1 with the data-key line
- [x] The data-key line of the native daemon equals the line of the Bun daemon for the same cause
- [x] A home with no `cred_live` gives the same `credentials.db` rows as before this slice (the existing fixtures pass unchanged)
##### Performance
- [x] `daemon idle` and `daemon with 15 jobs` stay under 30 MB on a live home and on a `credentials.db` home
- [x] No budget JSON changes without a `Budget-Increase:` line
##### Security
- [x] `ToString` of each new record shows no key and no credential value
- [x] NativeAOT publish has zero IL and trim warnings

#### Acceptance Criteria
- [x] Given a live home, when the native daemon serves, then the native phone listener reads its number key through its grant
- [x] Given a live home with `DG_DAEMON_NATIVE=0`, when the daemon serves, then the same credentials read

### Slice 10 — cred-migrate

Accept ADR 0071, then move the rows of `credentials.db` into `cred_` inside the Bun one-shot, behind the gate. A failed step leaves the home on `credentials.db`. A finished move fences the old file. Most of this slice is TypeScript; the C# part is the gate key and one prestart fact.

#### Engineering
- [x] First step: set `docs/adr/0071-*.md` to `Accepted (implemented in part: spec 033 slices 1 to 10)`; name `pw_`, `stat_`, `memory_`, `phone_`, `daemon_`, the `[age]` mirror and the cleanup as planned and not implemented
- [x] Record the Decisions section of this plan in ADR 0071: the gate with both paths live, the fence, the recovery line, the CI pin; mark open questions 1 and 9 as answered; keep the other open questions open
- [x] Add one link line to `docs/adr/0006-credential-store.md` that names ADR 0071 as the change of the store's place; do not rewrite ADR 0006
- [x] Update `.agents/decisions/0071-*.md`, `.agents/decisions/README.md` and `docs/adr/toc.md` to the accepted status and rules
- [x] Gate: `DG_DB_MIGRATE` (the env var wins) and `[db] migrate` in `config.toml`, default false, parsed in `dg-toml.ts` and in C# `DgToml`, with the config parity fixtures regenerated
- [x] `dgdb/migrate/cred.ts` exports `migrateCredentials(paths, seams)`; `runPrestart` calls it after `migrateStores`, only when the gate is on
- [x] The migration runs under the install lock, and only when no live daemon holds this state folder (the pid of `daemon.pid` is not alive)
- [x] Step 1: `assertAge`, `ensureAgeKey`, `openDgDb`, `ensureDek`, `migrateDomain` for `cred`
- [x] Step 2: write a `.db.age` backup of `credentials.db` with `createBackups`
- [x] Step 3: hold `BEGIN IMMEDIATE` on `credentials.db`; decrypt each value with the old key and seal it with the DEK in memory
- [x] Step 4: one `BEGIN IMMEDIATE` on dg.db deletes any `cred_` rows, inserts each credential row and each grant row, and sets `cred_live` = 1 and `cred_migrated_at` (milliseconds)
- [x] Step 5: verify equal row counts, `PRAGMA integrity_check` = `ok` and a decrypt of every `cred_credentials` row; a failure removes `cred_live` and the rows in one transaction
- [x] Step 6: set `PRAGMA user_version = 1001` on `credentials.db` (old version plus 1000), then release its lock
- [x] A home with no `credentials.db` gets `cred_live` = 1 and an empty `credentials.db` stub at `user_version` 1001
- [x] A second run on a live home fences an old file that has no fence and copies nothing
- [x] Each skip or stop prints one stderr line; the one-shot still exits 0 and writes its stamp
- [x] When the recipients file has one recipient, print the line `dg daemon: dg.db has one age recipient; add a recovery recipient to <config>/age-recipients.txt and run dg backup init`
- [x] C# `PrestartFacts` gets `MigrateGate` and `CredLive`; `PrestartReason.DgDbNotLive = 32` is set when the gate is on and `cred_live` is not 1; both facts are read with no write
- [x] After a one-shot that left the home not live, native serve goes on with `credentials.db` and prints nothing more
- [x] `dg doctor` reports the gate, `cred_live`, the age version found and the identity source; it warns when dg.db holds a DEK and the recipients file has one recipient; it reads no secret
- [x] `docs/runbooks/dg-db.md` (linked from `docs/runbooks/INDEX.md`): the skip lines, the data-key failure and the manual rollback (stop the daemon; `PRAGMA user_version = 1` on `credentials.db`; delete `cred_live` and the `cred_` rows; gate off; start); it states that credentials written after the cutover are lost by a rollback
- [x] `docs/config.md` documents `DG_DB_MIGRATE` and `[db] migrate`

#### Testing Criteria
##### Contracts
- [x] Input: a legacy fixture home with 2 credentials and 1 grant, gate on. Output: equal values, meta and grant hashes through the store API; `cred_live` = 1; `credentials.db` at `user_version` 1001
- [x] No age found: the line `dg daemon: dg.db migration skipped: age 1.4.0 or later was not found; credentials stay in credentials.db`; no file changes; the daemon serves from `credentials.db`
- [x] A recipient with no identity: the line `dg daemon: dg.db migration skipped: an age recipient exists but its identity is missing; restore it from your backup or set DG_AGE_IDENTITY; credentials stay in credentials.db`
- [x] A live daemon on the state folder: the line `dg daemon: dg.db migration skipped: a daemon is running for this state folder (pid <pid>)`
- [x] A verify failure: the line `dg daemon: dg.db migration stopped: the credentials copy did not verify; nothing was changed`; `credentials.db` gets no fence
- [x] Gate off: the one-shot makes no dg.db and prints no migration line
- [x] The `credentials.db` code of both runtimes refuses the fenced file with `database schema user_version 1001 is newer than this binary's supported version 1 — refusing to open a database written by a newer build`
- [x] After the rollback steps of the runbook, both runtimes serve the credentials of the migration time from `credentials.db`
- [x] `scripts/native-daemon-parity.ts` with `DG_DB_MIGRATE=1` passes the credential specs of the `native` list with the native binary
##### Edge cases
- [x] A kill after step 4 and before step 6: the next start serves from dg.db, and the next one-shot fences the old file
- [x] A kill inside step 4: no `cred_live`; the next run copies again and ends with no duplicate row
- [x] Two one-shots at the same time: one migrates; the other waits and then finds a live home
- [x] A `credentials.db` whose key does not resolve: the migration skips with the key text and changes nothing
- [x] A fresh home with the gate on: `cred_live` = 1, the fenced stub exists, and `dg credentials set` works in both runtimes
##### Security
- [x] No plaintext credential value is written to a file or a log line during the migration
- [x] The `.db.age` backup holds no `SQLite format 3` text
- [x] `dg doctor` prints no identity, no key and no credential value

#### Acceptance Criteria
- [x] Given a home from release 9.16.0 and the gate on, when the daemon starts natively, then every credential and grant reads as before and the old file has its fence
- [x] Given the gate off, when the daemon starts, then nothing in the home changes
- [x] Given a migrated home, when a release 9.16.0 `dg` starts its daemon, then it stops with the forward-only text and changes no file

## Decisions

The human answered these on 2026-12-16. Slices 4 to 10 follow them.

| # | Question | Answer |
| --- | --- | --- |
| 1 | Store path during rollout, the Bun daemon fallback, and a host without age | A gate with both paths live. Both runtimes keep `credentials.db` and add `cred_` in dg.db. The Bun daemon reads and writes dg.db on a migrated home (the ADR 0070 rule holds). A host with no age 1.4.0 skips the migration and stays on `credentials.db`. |
| 2 | When is ADR 0071 Accepted? | Before the migration code lands: the first step of slice 10. |
| 3 | Gate name and default | `DG_DB_MIGRATE` and `[db] migrate`, default off. |
| 4 | Supply of age | Pinned and checksummed in CI in slice 5, with the `pin-wormhole` pattern. The installers ship it in a later PR. |
| 5 | Tombstone of a migrated store | A `user_version` fence at the old version plus 1000. |
| 6 | Recovery recipient | Migrate, print one line on how to add a recovery recipient, and warn in `dg doctor`. |
| 7 | PR and bundle | Slices 4 to 10 are one PR in this bundle (`pr_strategy: single`). Each later PR gets a new bundle. |

Decisions taken from the code:

- The home state picks the store, and the env does not: `core_meta.cred_live = 1` means `cred_` in dg.db. The gate decides only if the migrator runs. There is never a dual write.
- C# has the read side only: open, domain guard, identity read and `age -d`. Key making, wrap, rewrap, backup and migration stay in TypeScript (the ADR 0070 pattern).
- The C# code lives in `native/src/Dg.Daemon/DgDb/**`, because the daemon is the only consumer. It moves to Dg.Core when a second project needs it.
- The migration runs in the Bun one-shot `daemon __prestart`, not in `dg install`, because no daemon of that state folder is live at that point.
- `cred_` tables keep the `credentials.db` v1 shape. The AAD is `{d: "credentials.value", s: "cred_credentials", r: <name>, v: 1}`.
- Golden rows use a fixed test DEK with injected nonces. No identity-shaped literal is committed. A real-age round trip makes its key at test time.
- `scripts/dgdb-fixtures.ts` writes `pkg/common/fixtures/dgdb/`; the daemon fixture registry is rooted at `fixtures/daemon`.
- After a migration, each daemon start needs age and the identity in both runtimes. A failure is exit 1 with one line. It never reads old data and never opens the breaker.
- A rollback is a manual runbook procedure (ADR 0036 and ADR 0071 allow no rollback command). Nothing is deleted in this PR.

## Later PRs

These are outlines, not slices of this bundle. Each PR gets its own bundle and its own slice plan when its open questions have answers. Nothing here is a task.

| PR | Work | Primary writers | Depends on |
| --- | --- | --- | --- |
| B | `age-install-gate-flip`: the installers ship the pinned age of slice 5, both age runners search the installed folder, the gate default becomes on, and `release.yml` proves `cred_live` on 6 platforms in both runtimes | Bun installers, both age runners | PR A |
| C | `pw-states`: each named pw state as one envelope in `pw_states`; no plaintext state path in argv (`state-restore.ts`) | Bun only | PR A |
| C | `stat-tables`: the stat ledger in `stat_` tables; import the `dgdb/db` leaf, not the barrel; the `stat checklist` RAM budget holds; specs set `DG_HOME` and `AI_STATE_DIR` | Bun only | PR A |
| C | `memory-tables`: `memory.db` in `memory_` tables with the FTS5 index | Bun only (`dg-agent`) | PR A |
| D | `phone-keys-to-cred`: each `in_store = 0` key moves to the credential store, so `phone_keys` holds no `nsec` | Bun phone verbs | PR A |
| D | `phone-tables`: the 20 phone tables as `phone_` tables for the C# listener and the Bun verbs in one commit | C# and Bun, both live | PR B |
| E | `daemon-tables`: the `daemon.db` v16 tables as `daemon_` tables under the DEK; the guard moves from `user_version` 16 to `schema_migrations`; a generated `daemon_` snapshot in rowid order replaces `daemon-schema-v16.sql` | C# daemon, Bun fallback | PR B |
| F | `age-config-mirror`: `[age] recipient` in `config.toml` with the Dg.Config parity change | Bun and C# config | PR A |
| F | `legacy-cleanup`: `dg clean --legacy` writes one verified `.tar.age`, waits, then removes the old files; the `credentials.db` code path leaves both runtimes | Bun | all of the above |

Facts that the later bundles must use:

- `phone.db` has two live writers today: the C# listener and the Bun `dg agent phone` verbs. This is not a fallback case.
- The native listener reads invite secrets by equality (`PhoneDb.Contacts.cs`) and writes message text (`PhoneDb.Threads.cs`). Envelopes there need age at listener start, a blind index for the invite lookup, and age in the release smoke that has no `dg-core`.
- These files read `daemon.db` by SQL outside the store: `native/src/Dg.Phone/Listener/PhoneListenCommand.cs`, `pkg/dg-agent/src/phone/roster.ts`, `pkg/dg-agent/src/memory/commands.ts`, `native/src/Dg.Daemon/Commands/JobHost.cs` and `native/src/Dg.Daemon/Gate/PrestartFactsGatherer.cs`.
- Overwatch lane keys and merge ids are an HMAC under a key from the `daemon.db` data key. Each row also holds the chat and the MR text as envelopes, so a re-key can compute the ids again.
- The prune path of both runtimes runs `wal_checkpoint(TRUNCATE)` and a test expects a WAL of length 0. With other writers on dg.db that test cannot stay as written.
- `stat.db` and the pw states are under the AI state root. Specs isolate them with `AI_STATE_DIR`, but dg.db resolves from `DG_HOME`. A spec that sets only the first variable writes to the real dg.db.
- ADR 0066 keeps its rule for a newer ledger: one line that names `dg upgrade`, exit 0, no write. `migrateDomain` throws instead, so `dg stat` must catch `DgDbForwardOnlyError`.
- `sqlite-unused.ts`, the phone `unused` layout entry and the C# `LegacyLayoutProbe` decide "used" from `daemon.db`, `credentials.db`, `key` and `phone.db`. A migrated home must still count as used.

Open questions (the numbers are those of the re-plan report of 2026-12-16):

- ⚑ RATIFY 8 (PR E): when does `daemon_` move? — now, in both runtimes / after the Bun daemon is removed / now, and the Bun daemon refuses a migrated home — Recommendation: after the removal; `pkg/dg-daemon/src/store/index.ts` is 2,493 lines and the work would be done twice.
- ⚑ RATIFY 9 (PR E): direct SQL readers of sessions. — keep read-only SQL on `daemon_sessions` as a named exception / move them to a daemon API — Recommendation: the exception, with an ADR 0071 edit; discovery must work with no daemon.
- ⚑ RATIFY 10 (PR C): stat moves from the AI state root into `<dg state>/dg.db`. — move as ADR 0071 says / leave stat out — Recommendation: move.
- ⚑ RATIFY 11 (PR C and D; ADR 0071 open question 8): who unwraps the DEK outside the daemon? — each owner runs age / secrets go through the daemon — Recommendation: each owner for `pw`; for phone see item 12.
- ⚑ RATIFY 12 (PR D; ADR 0071 open question 4): phone text and invite secrets. — envelopes for both / invites only / a plain move now, with `nsec` out of the table — Recommendation: the plain move first.
- ⚑ RATIFY 13 (PR C; ADR 0071 open question 3): memory full text. — keep FTS5 in plain text / search by scan — Recommendation: keep, as ADR 0005 says.
- ⚑ RATIFY 14 (PR E): `/status` fields `keySource` and `versions.userVersion` after `daemon_` moves. — keep the names with new sources / new fields — Recommendation: keep the names; no HTTP contract change.
- ⚑ RATIFY 15: the `config_*` prefix is in the ADR 0071 table and in no PR. — out of scope / add a PR — Recommendation: out of scope.
- ⚑ RATIFY 16 (PR F): the wait window before `dg clean --legacy` removes files. — 14 days / 30 days / a flag with no default — Recommendation: 30 days, the state TTL.

## Slice Summaries

**Slice 4 (dgdb-paths-native-open).** `resolveDgPaths` and C# `DgPaths` now return `dgDbPath` = `<stateDir>/dg.db` (paths.expected.json regenerated). `native/src/Dg.Daemon/DgDb/` adds `DgDb.Open(path, domains)`: it returns `DgDbAbsent` for no file, no `core_meta` or an empty file (creating nothing), refuses a directory or FIFO through `RegularFile.Is` without blocking, sets 0600, runs the domain guard (`DgDbForwardOnlyException`, same text as TypeScript) before it switches to WAL, then applies busy_timeout 5000, WAL with the busy retry, synchronous NORMAL and foreign_keys ON. `DomainVersion` and `ReadMeta` (blob or text, `dek_wrapped` must be a blob) are the only reads. `scripts/dgdb-fixtures.ts [--check] [--dir]` writes `pkg/common/fixtures/dgdb/core.json` from a TypeScript-made dg.db; `dgdb-fixtures.spec.ts` runs the check. ADR 0071 sequencing text and its decision file are updated, and the wrong comment in `identity.ts` is gone. In a full `bun test pkg/dg-daemon/__tests__/dgdb pkg/common pkg/skills-test` run, `identity edges > uses the OS keychain` fails with and without this slice (test-order issue, passes alone).

**Slice 7 (backup-source-paths).** `backupSources` and `restoreBackup` take the stat ledger from `<stateRoot()>/stat/stat.db` (one private `statDbPath` helper in `backup.ts`), so `dg backup create` now writes `stat-<UTC>.db.age` for a host with `~/.local/state/ai/stat/stat.db` and ignores a stale `<dg state>/stat/stat.db`. `restoreBackup` now runs the live-store check before the exists check, so `--out <AI state>/stat/stat.db` (and its -wal/-shm) gives `is a live store file; restore to a new path` even when the file exists. pw states stay out of the set. A new spec `backup-source-paths.spec.ts` covers the contracts; the old dg-state stat tests were updated. The test home fence (`test-home-fence.ts`) now also sets `AI_STATE_DIR` inside the fence: Bun's `os.homedir()` ignores the faked `HOME`, so without it every backup spec read the real `~/.local/state/ai/stat/stat.db`.

**Slice 5 (age-ci-pin).** `scripts/pin-age.ts` pins age 1.4.0 for `linux-x64`: asset `age-v1.4.0-linux-amd64.tar.gz`, SHA-256 `63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd`. The value is the one the GitHub release reports as the asset digest, and a local download hashed to the same value. `--check` re-downloads and compares through `pinDiff`, now exported from `pin-wormhole.ts`. `--install <dir>` checks the SHA-256 before it unpacks, then places only `age` and `age-keygen` (mode 0755); a changed byte exits 1 and creates no folder. New `age-pin.yml` runs `--check` on a change to the script or the workflow. `native.yml` (linux-x64 leg) and `dg-daemon-blt.yml` install it and set `DG_AGE_DIR` and `DG_REQUIRE_AGE=1`. `real-age.spec.ts` now runs, and so fails with the `age 1.4.0 or later` line, when `DG_REQUIRE_AGE=1` and age is missing; unset, it skips as before. Only linux-x64 is pinned because no other CI leg runs age yet; PR B adds the rest. `actionlint` was not installed, so the three workflows were checked as YAML only; CI proof comes with the PR.

**Slice 6 (native-age-unwrap).** `native/src/Dg.Daemon/DgDb/` now has the read side of the age key. `AgeRunner : IAgeRunner` resolves `age` from an absolute `DG_AGE_DIR` (regular file) or `ExecutableLookup.Which` on PATH, runs it through `ProcessLauncher.Capture` (30 s, or a positive finite `DG_AGE_TIMEOUT_MS`, clamped to the timer range; stdout capped at 4 KiB, stderr at 8 KiB) with the seam environment as the whole child environment, and never reads the process environment. `AgeIdentityReader(stateDir, KeychainSeams)` reads the `DG_AGE_IDENTITY` file, then the keychain (`KeychainAccounts.For` plus `:age-identity` through `GuardedBackend`; `DpapiBackend` at `<state>/identity.dpapi` on Windows), then `<state>/identity.agekey`; the backend is built only when `DG_AGE_IDENTITY` is unset, the file is read through `RegularFileRead` (non-blocking open, mode from the open handle, 64 KiB limit), so a FIFO or folder is refused and never blocks, and `Require()` gives the TypeScript no-identity text. `PqIdentity` is the hand scanner (a spec compares it with the regex over several hundred mutated lines). `DekUnwrap.Unwrap(DgDb | bytes, Secret)` writes the wrapped key to a 0600 file in a fresh 0700 folder under the temp root, runs `age -d -i - <file>` with the identity and `\n` on stdin, removes the folder in a `finally`, and returns an `UnwrappedDek` (32 bytes exactly, `KeyId` as `dekId`, `Dispose` clears it); the capture snapshot is zeroed with `CryptographicOperations.ZeroMemory`, and the identity is redacted from a stderr line that echoes it. The `MemoryStream` and the 8 KiB chunk inside `CaptureBuffer` are in `Dg.Core` and are not cleared. `scripts/dgdb-fixtures.ts` writes `identity.json` (every error text comes from making the real TypeScript function throw; account names; key ids from the real `dekId`; no identity-shaped text), and `scripts/dgdb-parity-home.ts <dir>` makes a home with real age, a 0600 identity file and `ensureDek`. Real age through `Dg.Parity.Tests/Daemon/DgDbRealAgeTests.cs` (with a module initializer for the setsid word) fails, not skips, when `DG_REQUIRE_AGE=1` and age 1.4.0 is missing. One edit outside the slice list: `ProcessLauncher.FeedStdin` rethrew `Pipe is broken` from `Close()` when a child exited without reading its stdin (real age does that for a wrapped key that is not an age file), so `Capture` threw instead of returning stderr; it now ignores that `IOException`, with a regression test in `Dg.Core.Tests`. The native publish of `Dg.Cli` (`TreatWarningsAsErrors`, trim, AOT and single-file analyzers) has zero warnings, the new code is not linked into the binary (14,887,712 bytes, budget 15,300,000), and `daemon idle` (23.9 MB) and `daemon with 15 jobs` (26.8 MB) stay under 30 MB with no budget file changed. Nothing calls the new code in serve yet.

**Slice 8 (cred-tables-bun).** `dg-db-cred-v1.sql` and `dgdb/domains/cred.ts` add the `cred` domain (`cred_credentials`, `cred_grants`, no `crypto_meta`); `credLive(db)` is true only for the integer 1, and `credLiveAt(path)` reads the flag through a read-only open, so no file, an empty file or a file without `core_meta` is not live and nothing is created. `readDek(db, run, store)` unwraps and never makes a key; `ensureDek` shares its unwrap. `CredentialStore.open` keeps its signature: live home means the dg.db backend (migrate the `cred` domain, `readDek`, AAD `{d: "credentials.value", s: "cred_credentials", r: <name>, v: 1}`, never `credentials.db`, `daemon/key` or the `chat-store-kek` entry), every other state means `credentials.db` as before. A failed key read throws `DgCliError` (exit 1) `cannot open the dg.db data key: <reason>`. Every write now runs in one `BEGIN IMMEDIATE` on both backends. A new `StoreSeams.credentials` (age runner, identity store, IV, clock, token) feeds the specs and the fixture only. Parity items from the slice 6 report: `readIdentityFile` now opens without blocking, refuses a non-regular file, treats a file over 64 KiB as not post-quantum (same as C#), and says `cannot be read` for an open or read failure; a missing `DG_AGE_IDENTITY` file reads `age identity <path> was not found`; `readDek` says `dg.db holds no wrapped data key; run the install step first`. `identity.json` holds the four texts and `cred.json` holds the test-only key, nonces, AAD, and the expected rows of `set`, `grant` and `delete`; `credentials-store-backends.spec.ts` runs the shared cases on both backends and replays `cred.json`. `native.yml` now also triggers on `scripts/dgdb-*.ts` and `pkg/common/fixtures/dgdb/**`.

**Slice 9 (cred-tables-native).** `CredentialsDb.OpenDgDb(DgDb)` is the second factory (same nine statements, table names `cred_credentials` and `cred_grants`; the owner of the connection is the `DgDb`). `CredentialsBootstrap.Open` first asks `DgDb.IsFlagSet(path, "cred_live")` (a read-write open that writes nothing and leaves no WAL files; false for no file, no `core_meta`, a non-integer or any value but 1) and then calls `CredentialsDgDb.Open`: it opens dg.db with the `cred` domain at version 1, refuses a `cred` or `core` domain above the supported version with the forward-only text, reads the identity (`AgeIdentityReader`), unwraps the DEK (`DekUnwrap`), builds the `CipherBox`, zeroes the DEK, and hands the interpreter the AAD scope `cred_credentials` and format version 1; every other state takes the old path unchanged (scope `credentials`). Any identity, age or key failure becomes `DekUnavailableException("cannot open the dg.db data key: <reason>")`; `DaemonServe` prints `dg daemon: <message>` through `Redaction`, returns exit 1 with `counts` false, so nothing binds, no pid file is written, `NotNative` is not returned and `Breaker.Forget` removes the start. The unwrap failure of a text `dek_wrapped` now says `dg.db holds no wrapped data key; run the install step first`. The reducer and the effect set are unchanged. `ProcessLauncher.Capture` now wipes its buffers (slice 6 ratify, option c): `WipingBuffer` zeroes the old array on growth and everything at the end, and the 8 KiB read chunk is zeroed after each copy and at the end. The identity reader now agrees with TypeScript where the parity table (`DgDbIdentityParityTests`, 60 cases through Bun and C#) found a difference: `JsWhiteSpace.Trim` (U+0085 and U+001C to U+001F are kept, as in JavaScript `trim`), a path below a regular file reads `cannot be read` and not `was not found`, and a keychain value decodes like Node `base64` (unpadded, URL-safe, spaces and line breaks inside). `dgdb` mode: `credentials-interop-home.ts` (a home made with `scripts/dgdb-parity-home.ts --live`, which now also takes `DG_AGE_IDENTITY`), `credentials-store-interop.spec.ts` (fails, not skips, when `DG_REQUIRE_AGE=1` and the writer made no home), `CredentialsInteropWriterTests` and `CredentialsBunInteropTests` (real age, both directions, grant both ways). `NativeLiveCredentialsTests` runs the native binary on a live home: frames set, get, list, grant, delete; restart; the phone `GrantCredentialStore` reads `phone-friend/default/nostr-key`; `DG_DAEMON_NATIVE=0` reads and writes the same rows; four unwrap causes print the same line as the Bun daemon (the home has the stamp and `jobsVersion` 2, so the line comes from the native serve and the shim is not called); four unreachable starts leave `native-starts.json` empty and closed (on a home without the stamp the Bun prestart prints the same line and exits 1 before serve, so no start is recorded); a dg.db that is not live keeps `credentials.db`. One edit outside the slice list: `daemon-harness.ts` has an opt-in `DG_DAEMON_TEST_LIVE_HOME=1` (default off; each home is made live with `DG_AGE_IDENTITY`; daemon children run without `NODE_ENV=test` and with `DG_OPEN_COMMAND=true`, because `createIdentityStore` builds the keychain backend eagerly and refuses under test, which C# does not do when `DG_AGE_IDENTITY` is set; `scripts/dgdb-parity-home.ts` takes the shared identity as `--identity <file>`). With it the nine credential specs of the `native` list pass against the published binary on a live home, and the five main ones also on a default home. The native publish of `Dg.Cli` (warnings as errors, trim, AOT and single-file analyzers) has zero warnings and is 14,925,008 bytes (zstd 5,672,803; budget 15,300,000, 5,830,000); `daemon idle` is 24.3 MB and `daemon with 15 jobs` 27.1 MB on a live home (24.0 and 26.9 on a `credentials.db` home); no budget file changed.

**Slice 10 (cred-migrate).** ADR 0071 is Accepted (implemented in part: spec 033 slices 1 to 10); it names `pw_`, `stat_`, `memory_`, `phone_`, `daemon_`, the `[age]` mirror and the cleanup as planned, records the gate, the fence, the recovery line and the CI pin in a new Rollout section, and answers open questions 1 and 9. The decision file (rules: C# writes only `cred_` rows through `CredentialsDb`; the move runs only in the Bun one-shot behind the gate under the install lock; the fence and the manual rollback) and its README are regenerated; ADR 0006 and its decision file got one link line. `dg adr lint --changed --base origin/master` passes. The gate is `DG_DB_MIGRATE` (env wins, 1/true/yes/on and 0/false/no/off, case-insensitive) over `[db] migrate` over false: `dbMigrateEnabled` in `dg-toml.ts` and `DgToml.DbMigrate`, `DgSettings`, `DgTomlValidator` and `ConfigRules` in C#, with the config fixtures, settings cases and `dg config` list text regenerated. A value that does not parse is an error in TypeScript (the one-shot prints one skip line and runs no move) and off in C#. `dgdb/migrate/cred.ts` exports `migrateCredentials(paths, seams)`: under `withInstallLock` and only when `daemon.pid` names no live process, it runs `assertAge`, `ensureAgeKey`, `openDgDb`, `ensureDek` and `migrateDomain`, writes a credentials-only `.db.age` backup (`createBackups(..., only)`; an earlier backup of the same second is reused), holds `BEGIN IMMEDIATE` on `credentials.db` while it decrypts each value with the old key and seals it with the DEK, then one `BEGIN IMMEDIATE` on dg.db deletes `cred_` rows, inserts every credential and grant, and sets `cred_live` = 1 and `cred_migrated_at`. It then verifies counts, `integrity_check` and a decrypt of every sealed row against the old value; a failure removes the rows and `cred_live` in one transaction and prints the verify line. The fence `PRAGMA user_version = 1001` (old version plus 1000) is set inside the held transaction and committed last; a fence failure leaves the home live, prints one line and the next one-shot fences the file. A home with no `credentials.db` gets `cred_live` = 1 and a fenced empty stub; a live home with an unfenced old file only fences it. Each skip or stop prints one `dg daemon: dg.db migration ...` line and the one-shot still exits 0 and writes its stamp; one age recipient adds the recovery line. `credentials-store.ts` exports the layouts, `credentialAad`, `openLegacyCredentials`; `domains/cred.ts` adds `markCredLive` and `clearCredLive`; `runPrestart` calls `moveCredentials` after `migrateStores` and a data-key failure on a live home still exits 1. Native: `PrestartFacts` gets `MigrateGate` and `CredLive`, `PrestartReason.DgDbNotLive = 32` is set when the gate is on and `cred_live` is not the integer 1, and `CredentialsNotFenced = 64` (a fact beyond the plan, from the first Codex review) when the home is live but `credentials.db` is empty or has a user_version of 1 or less, so a failed fence or a crash before it is retried by the next native start; `DbMigrateGate` reads the gate with the Bun rules and the facts read the flag with `DgDb.IsFlagSet` and the fence from the file header (no write, no new file, any read error is not live), so C# never migrates; a one-shot that left the home not live does not block serve and the next start retries, while a prestart lock that times out with these reasons still holding throws, because the peer may still be moving. `dg doctor backup` gets `db-migration` (gate, `cred_live`, age version from `DG_AGE_DIR` or PATH, identity source from `identityLocation`, which reads no secret; warns with a fix when the gate is on, the home is not live and age is missing or older than 1.4.0) and `age-recipients` (warns when dg.db holds a wrapped DEK and the recipients file has one recipient). Slice 9 RATIFY 1 option (a) is done: `createIdentityStore` builds the keychain lazily, only when `DG_AGE_IDENTITY` is unset, so the harness no longer deletes `NODE_ENV` or sets `DG_OPEN_COMMAND`; the in-process identity seam of the harness also applies when `DG_DB_MIGRATE=1`, and the harness fails a native boot with the gate on whose home is not live and fenced. Docs: `docs/runbooks/dg-db.md` (linked from `INDEX.md`; the skip lines, the data-key failure, the manual rollback with the SQL blocks that `migrate-rollback.spec.ts` runs literally, and the loss of credentials written after the move), `docs/config.md` (`db.migrate`, with the note that a `daemon.native = false` host never runs the one-shot at start) and a line in the native-daemon runbook. Tests: `migrate.spec.ts`, `migrate-real-age.spec.ts` (kill after step 4 and inside step 4 with a real SIGKILL), `migrate-rollback.spec.ts`, `prestart-migrate.spec.ts`, `identity-lazy.spec.ts`, `backup-doctor.spec.ts`; C# gate, facts, gate and fence-refusal tests; `NativeCredentialMigrationTests` on the published native binary with real age (move and fence, stay live with the gate off or on, gate off changes nothing, the Bun daemon never moves, no age prints one line each start, a fresh home, the runbook rollback and a gated move again). `DG_DB_MIGRATE=1 bun scripts/native-daemon-parity.ts` passes the six credential specs of the `native` list. No release 9.16.0 binary was run. The 9.16.0 home is the `credentials-grants` fixture, made by the legacy builder of this tree (the `CREATE TABLE` steps and the legacy AAD are unchanged since tag v9.16.0). The refusal by a 9.16.0 `dg` was read, not run: at `git show v9.16.0` the TypeScript `runMigrations` in `pkg/common/src/node/sqlite.ts` (unchanged since) and the C# `CredentialsDb` (`current > SchemaVersion`) both throw the forward-only text for `user_version` 1001; the same refusal runs in this tree in `migrate.spec.ts` and `CredentialsDbTests` (no byte changed). `docs/adr/toc.md` lists titles only, so it needed no change.

## Agent Notes
- (2026-12-20) Row B (installers that ship age) is bundle `035_native_age`: it links age libraries instead, and no installer ships age. See ADR 0073.
- (re-plan, 2026-12-16) Slices 1 to 3 merged in PR #312 as the squash commit fd8fec8c. That commit has no `slice-N:` subject, so `dg spec ready` reports slices 4 and 7 as blocked by slices 1 to 3. Treat slices 1 to 3 as committed.

## Issues Remediation
