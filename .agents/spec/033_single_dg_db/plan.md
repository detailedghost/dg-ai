---
feature: "One dg.db with field encryption and an age post-quantum key"
feature_snake_case: single_dg_db
date: "2026-12-12"
version: "1.0"
status: draft
current_slice: 3
pr_strategy: single
slices:
  - id: 1
    name: "dg-db-core"
    depends_on: []
    files: ["pkg/dg-daemon/src/dgdb/db.ts","pkg/common/data/dg-db-schema-v1.sql","pkg/dg-daemon/__tests__/dgdb/db.spec.ts"]
  - id: 2
    name: "age-keys-and-dek"
    depends_on: [1]
    files: ["pkg/dg-daemon/src/dgdb/age.ts","pkg/dg-daemon/src/dgdb/identity.ts","pkg/dg-daemon/src/dgdb/dek.ts","pkg/dg-daemon/__tests__/dgdb/**"]
  - id: 3
    name: "dg-backup"
    depends_on: [2]
    files: ["pkg/dg-daemon/src/dgdb/backup.ts","pkg/skills-cli/src/commands/backup.ts","pkg/skills-cli/src/backup/**","pkg/skills-cli/src/register-all.ts","pkg/skills-cli/__tests__/backup*.spec.ts"]
  - id: 4
    name: "fields-and-tables"
    depends_on: [1,2,3]
    files: ["pkg/dg-daemon/src/dgdb/**"]
  - id: 5
    name: "migrate-and-install"
    depends_on: [4]
    files: ["pkg/skills-cli/src/install/**","pkg/common/src/node/layout*.ts"]
  - id: 6
    name: "legacy-cleanup"
    depends_on: [5]
    files: ["pkg/skills-cli/src/install/clean*.ts"]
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
- Later slices (planned, not built here): move each store's tables into dg.db, install hook, config.toml mirror, legacy cleanup
### Excluded
- Any edit to pkg/dg-daemon/src/crypto, pkg/dg-daemon/src/store, daemon.db schema files, native/** or the C# parity fixtures (the C# daemon port owns them)
- Live browser profiles and signal-cli data (stay plain folders while running)
- The Nostr phone transport (secp256k1, ADR 0034 finding 9)
- Changing or deleting any live legacy file on a host in this PR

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

### Slice 4 — fields-and-tables

#### Engineering
- [ ] after the C# daemon port lands: cred_, daemon_, memory_ tables with the daemon.db v16 shape and the same envelopes
- [ ] phone_, stat_, pw_ tables per the ADR table map
- [ ] phone keys.nsec only in cred_; phone message text and invite secrets as envelopes
- [ ] key source: slice 4 keeps the data key that dg.db creates (core_meta.dek_wrapped) and re-encrypts each migrated field under it; it does not
      adopt the daemon.db or credentials.db data keys, which stay in their own stores until migration verifies the copy
- [ ] version guard: dg.db uses schema_migrations (one row per domain) and never PRAGMA user_version, so the C# DaemonDb user_version guard does not
      apply to dg.db
- [ ] AAD stays the ADR 0005 form {d, s, r, v}; for cred_*, phone_* and pw_* the fields s and r name the table and the row key, so a ciphertext cannot
      be moved to another table or row
- [ ] add dg.db to resolveDgPaths in dg-paths.ts and to the C# DgPaths in the same slice, with a parity test
- [ ] identity.ts imports the keychain backends from ../crypto read-only; after the C# port moves src/crypto, repoint that import

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [ ] a TS and a C# reader agree on every fixture row

#### Acceptance Criteria
- [ ] Planned, not built in this PR

### Slice 5 — migrate-and-install

#### Engineering
- [ ] install runs ensure for the age key, then copies each legacy store into dg.db and checks row counts and integrity_check
- [ ] config.toml [age] mirror, with the C# Dg.Config parity change

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [ ] a legacy fixture home migrates and reads back equal

#### Acceptance Criteria
- [ ] Planned, not built in this PR

### Slice 6 — legacy-cleanup

#### Engineering
- [ ] dg clean --legacy archives ~/.dg leftovers into one verified .tar.age, then removes them
- [ ] resolve symlinks into ~/.dg for daemon, grants, inbox, lib, runtime

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [ ] nothing is removed before the archive decrypts and lists

#### Acceptance Criteria
- [ ] Planned, not built in this PR

## Slice Summaries

## Agent Notes

## Issues Remediation
