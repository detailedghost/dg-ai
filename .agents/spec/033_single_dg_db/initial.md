# One dg.db with field encryption and an age post-quantum key — Initial Notes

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
