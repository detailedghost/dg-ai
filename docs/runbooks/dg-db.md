---
title: dg.db and the credential move
purpose: Move the credentials from credentials.db into dg.db behind the db.migrate gate, read the lines the move prints, fix a data-key failure, and roll back by hand.
owner: dg maintainers
last_verified: 2026-12-20
tags:
  - team:dg
  - component:dg-db
  - type:cli
---

# dg.db and the credential move

- [What it does and who uses it](#what-it-does-and-who-uses-it)
- [Config and secrets](#config-and-secrets)
- [Deploy](#deploy)
- [Verify](#verify)
- [Operate](#operate)
- [What to do on errors](#what-to-do-on-errors)
- [Roll back](#roll-back)
- [FAQ](#faq)
- [Owners](#owners)

## What it does and who uses it

`<state>/dg.db` is one SQLite file with field encryption. A random data key (the DEK) is wrapped to an age post-quantum recipient. The age identity is in the OS keychain or in a 0600 file. See [ADR 0071](../adr/0071-one-dg-db-with-field-encryption-and-an-age-post-quantum-key.md).

The credential move copies every credential and every service grant from `<state>/daemon/credentials.db` into the `cred_credentials` and `cred_grants` tables of `dg.db`. The home then reads and writes `dg.db`, in the native daemon and in the Bun daemon. The old file gets a fence, so no dg build opens it by mistake. Everyone who runs the daemon with the gate on uses it. The gate is on by default.

The move runs in the Bun one-shot `dg daemon __prestart`. The native daemon runs the one-shot at start when the gate is on and either `dg.db` is not live yet or `credentials.db` of a live home has no fence. A host with `daemon.native = false` never runs it at start; run `dg daemon __prestart` by hand with the gate on while the daemon is stopped.

## Config and secrets

| Name | Kind | Lives in | Controls |
|---|---|---|---|
| `DG_DB_MIGRATE` | Env var | The shell | `1` or `true` runs the move, `0` or `false` stops it. It wins over `db.migrate`. |
| `db.migrate` | Setting | `config.toml` | `true` runs the move at start; `false` turns it off. The default is `true`. |
| `DG_AGE_IDENTITY` | Env var | The shell | The path of an age identity file (mode 0600). It wins over the keychain and `<state>/identity.agekey`. |
| `DG_KEY_SOURCE` | Env var | The shell | `file` keeps a new age identity out of the OS keychain: it goes to `<state>/identity.agekey`. A home that has `<state>/identity.in-keychain` still reads the keychain. An existing Windows `identity.dpapi` is still read. |
| `<config>/age-recipients.txt` | File | The config folder | The public recipients, one `age1pq1` line each. No secret. |
| `<state>/identity.agekey` | File | The state folder | The age identity, mode 0600, when there is no keychain. This is a secret. |
| `core_meta.cred_live` | Row | `<state>/dg.db` | The integer `1` means the credentials are in `dg.db`. Any other state means `credentials.db`. |
| `<state>/backup/credentials-<UTC>.db.age` | Backup | The state folder | An encrypted copy of `credentials.db`, taken before the copy. |

`<state>` is the dg state folder, for example `~/.local/state/dg` on Linux, or `$DG_HOME/state` when `DG_HOME` is set.

## Deploy

1. [ ] Run `dg backup init`. It makes the age key and the recipients file. The move does the same when it finds none.
2. [ ] The gate is on by default. To keep the credentials in `credentials.db` for now, turn it off before the first start: `dg config set db.migrate false`, or `DG_DB_MIGRATE=0` for one shell.
3. [ ] Start the daemon: `dg daemon restart`.

The one-shot takes the install lock of the state folder and runs only when no daemon holds the state folder. It never prints a credential, a key or an identity.

## Verify

1. Run `dg doctor backup`. It reports the gate, `cred_live` and where the identity is. It warns while `dg.db` holds a data key and the recipients file has one recipient. It reads no secret.
2. Run `dg credentials list`. The names and the metadata equal the list from before the move.
3. A fenced file refuses to open: `PRAGMA user_version` of `<state>/daemon/credentials.db` is 1001.

## Operate

- **Recovery recipient:** the move prints `dg daemon: dg.db has one age recipient; add a recovery recipient to <config>/age-recipients.txt and run dg backup init`. Add one more `age1pq1` line, made on another machine with `age-keygen -pq`, then run `dg backup init`. It wraps the data key to every recipient. Keep the second identity off this host.
- **Each start needs the identity:** after the move every daemon start opens the data key with the age identity. dg links the age code and starts no age program. Keep the identity on the host.
- **Backups:** `dg backup create` writes `<state>/backup/<name>-<UTC>.db.age` for `dg.db` and for each legacy store that still exists.

## What to do on errors

Each line starts with `dg daemon: dg.db migration`. The one-shot still exits 0 and writes its stamp, so the daemon starts and serves from `credentials.db`.

| Line | Cause | Fix |
|---|---|---|
| `skipped: an age recipient exists but its identity is missing; restore it from your backup or set DG_AGE_IDENTITY; credentials stay in credentials.db` | `age-recipients.txt` exists, but the keychain and `<state>/identity.agekey` hold no identity. dg never makes a new key then, because the data key is wrapped to the old one. | Restore the identity from your backup, or set `DG_AGE_IDENTITY` to its file. |
| `skipped: a daemon is running for this state folder (pid <pid>)` | `daemon.pid` names a live process. | Run `dg daemon stop`, then start again. If the pid is not a dg daemon, remove `<state>/daemon/daemon.pid`. |
| `stopped: the credentials copy did not verify; nothing was changed` | The copy in `dg.db` did not equal `credentials.db`. dg removed the copy and set no fence. | Start again. If it repeats, keep `<state>/backup/credentials-*.db.age` and file a bug. |
| `skipped: <reason>; credentials stay in credentials.db` with a key or identity text | The old data key does not resolve, the OS keychain is locked, or `dg.db` is newer than this build. | Fix the named cause and start again. |
| `stopped: <reason>; credentials stay in credentials.db` | The backup, the read or the write of the copy failed. | Fix the named cause and start again. The next run copies again and leaves no duplicate row. |
| `finished, but credentials.db was not fenced: <reason>; the next one-shot fences it`, or the same text after `stopped: credentials.db was not fenced:` | The copy is live and verified, but the old file could not be fenced. | None. The next one-shot fences it. |
| `skipped: dg config: DG_DB_MIGRATE must be true or false (or 1, 0, yes, no, on, off). Next: fix or unset DG_DB_MIGRATE.; credentials stay in credentials.db` | The gate value or `config.toml` does not parse. | Fix or unset `DG_DB_MIGRATE`, or fix `config.toml`. |
| `skipped: dg config: <config.toml> cannot be read (ENOENT). Next: fix the link or the folder permissions, or set DG_DB_MIGRATE.; credentials stay in credentials.db` | `config.toml`, or a folder above it, is a link that points to nothing or loops, or dg may not read it. | Fix the link or the folder permissions, or set `DG_DB_MIGRATE`. |
| `dg daemon: cannot open the dg.db data key: <reason>` and exit 1 | The home is live, and the daemon cannot read the identity or cannot open the data key with it. It binds nothing, reads no old data and does not open the breaker. | Make the identity reachable: unlock the keychain, restore `<state>/identity.agekey`, or set `DG_AGE_IDENTITY`. Then start again. |
| `age decrypt failed: the age data is not valid` | The wrapped data key in `dg.db` is cut off or damaged, so it is not an age file. | Restore a `dg.db` backup from before the damage with `dg backup restore` (it writes a new file and never over an old one; see `dg backup restore --help`), then start again. If you have no backup, keep the file and file a bug. |
| `age decrypt failed: the age identity does not match any recipient` | The identity is valid, but the data key is wrapped to other recipients. It is the wrong identity, or the recipients changed. | Point `DG_AGE_IDENTITY` at the identity that matches a recipient in `<config>/age-recipients.txt`, or restore that identity from your backup. Then start again. |
| `age decrypt failed: the age identity is not valid` | The identity text is not an age post-quantum identity: it is cut off, has a wrong character, or is in lower case. | Restore the identity from your backup, or point `DG_AGE_IDENTITY` at a good file. Then start again. |
| `database schema user_version 1001 is newer than this binary's supported version 1` | An older dg opened the fenced `credentials.db`. | Update dg. To go back to the old file, roll back by hand. |

## Roll back

A rollback loses every credential and grant written after the move. Copy them out first if you need them.

1. Stop the daemon: `dg daemon stop`.
2. Turn the gate off: `dg config set db.migrate false`, and unset `DG_DB_MIGRATE`. Otherwise the next start moves the credentials again.
3. Open the old file with `sqlite3 "<state>/daemon/credentials.db"` and remove the fence:

```sql credentials.db
PRAGMA user_version = 1;
```

4. Open `sqlite3 "<state>/dg.db"` and make the home not live:

```sql dg.db
BEGIN IMMEDIATE;
DELETE FROM core_meta WHERE key IN ('cred_live', 'cred_migrated_at');
DELETE FROM cred_credentials;
DELETE FROM cred_grants;
COMMIT;
```

5. Start the daemon: `dg daemon start`. Both runtimes serve the credentials of the move from `credentials.db`.

To go forward again, turn the gate on and restart the daemon.

## FAQ

**Does the move change my data when the gate is off?** No. With the gate off dg makes no `dg.db` and prints no migration line.

**Can a failed move lose a credential?** No. The old file is read under a write lock, copied, verified and only then fenced. A failed step leaves the home on `credentials.db`. A kill after the copy and before the fence leaves the home live, and the next one-shot fences the file.

**Why does each daemon start need the identity after the move?** The credential values are encrypted with the data key, and the data key is wrapped to the age recipient. Only the matching identity can open it. dg does this inside its own process.

## Owners

dg maintainers.
