---
covers: ["pkg/dg-daemon/src/dgdb/**","pkg/common/data/dg-db-schema-v1.sql","pkg/common/data/dg-db-cred-v1.sql","pkg/skills-cli/src/backup/**","pkg/skills-cli/src/commands/backup.ts","native/src/Dg.Daemon/DgDb/**","native/src/Dg.Daemon/Store/CredentialsDb*.cs","pkg/dg-daemon/src/store/credentials-store.ts","docs/runbooks/dg-db.md"]
---

[ADR 0071](../../docs/adr/0071-one-dg-db-with-field-encryption-and-an-age-post-quantum-key.md)

- dg state is one SQLite file, `<state>/dg.db`: WAL, `busy_timeout = 5000`, short `BEGIN IMMEDIATE` writes, never held across network or crypto.
- There is no database password. Open by the path from `resolveDgPaths`. Only fields are encrypted: AES-256-GCM envelopes with the ADR 0005 AAD.
- The DEK is 32 random bytes in `core_meta.dek_wrapped`, wrapped in the age format to the `age1pq1` recipients. Unwrap it in memory only.
- Refuse any recipient that is not `age1pq1`. How age runs (a linked library, no `age` program, no age to install) is in decision 0073: [ADR 0073](../../docs/adr/0073-dg-links-age-libraries-and-runs-no-age-program.md).
- The recipient file is `<config>/age-recipients.txt`. The identity is in the keychain (`dg-server`, account suffix `:age-identity`),
  else `<state>/identity.agekey` at 0600 in a 0700 folder. Never put the identity in the config folder. `DG_AGE_IDENTITY` overrides.
- Never create a new identity when a recipient exists without one: the DEK is wrapped to the old key.
- Tables are prefixed by domain (`config_`, `daemon_`, `cred_`, `phone_`, `stat_`, `memory_`, `pw_`). One owner program per prefix; others read through it.
- Migrate each domain with `migrateDomain`: forward-only, one version per domain in `schema_migrations`, each step in its own transaction.
- Keep the schema as SQL in `pkg/common/data/dg-db-schema-v1.sql`, equal to `CORE_SCHEMA_SQL`. The C# port reads the same file.
- C# opens dg.db through `native/src/Dg.Daemon/DgDb/**` only. It never creates the file, never writes `schema_migrations` or `core_meta`,
  and writes only `cred_` rows, through `CredentialsDb`. Key making, wrap, backup and data migration stay in TypeScript.
- `core_meta.cred_live = 1` (the integer) means the credentials are in the `cred_` tables; every other state means `credentials.db`.
  Never write both stores.
- The credential move runs only in the Bun one-shot `daemon __prestart`, behind `DG_DB_MIGRATE` or `[db] migrate` (default on; see [ADR 0073, Gate default](../../docs/adr/0073-dg-links-age-libraries-and-runs-no-age-program.md#gate-default)), under the install lock,
  and never while a daemon holds the state folder. C# only asks for the one-shot when the gate is on and either `cred_live` is not 1 or the old `credentials.db` of a live home has no fence.
- A migrated `credentials.db` gets `PRAGMA user_version` = its old version plus 1000, so every runtime refuses to open it. A rollback is the manual
  runbook `docs/runbooks/dg-db.md`; it loses credentials written after the cutover.
- `dg backup` writes `.db.age` through `VACUUM INTO` and the age library of decision 0073 ([ADR 0073](../../docs/adr/0073-dg-links-age-libraries-and-runs-no-age-program.md)). `restore` goes to a new path only. `prune` keeps the last copy.
- Leave live browser profiles and `signal-cli` data as plain folders. `age` is for cold snapshots only.
- `dg clean --legacy` removes nothing until its `.tar.age` archive decrypts and lists.
