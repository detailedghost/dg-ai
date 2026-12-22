# The phone listener runs native

Status: Accepted (implemented in spec `031_native_phone_listener`)
Date: 2026-12-08
Topic: Platform

Amended by: [ADR 0069](0069-the-native-phone-listener-runs-roster-exchange.md) (the roster-on fallback is gone).
Amended by: [ADR 0075](0075-phone-completes-its-move-to-c.md) (a missing or older `phone.db` and a number key kept in a file no longer fall back).
Related: [ADR 0058](0058-dg-moves-to-c-nativeaot-in-stages.md) (this record is the first part of its stage 2).

## Context

- `dg agent phone listen` runs all day, once per person. The Bun listener holds 43 to 55 MB of RSS.
- Stage 1 of ADR 0058 gave dg a C# front door with a per-feature opt-out and a Bun fallback.
- The listener needs SQLite, NIP-44 and NIP-59 crypto, a relay pool, AES-256-GCM image transfer through
  wormhole-william, the PHI vault and the `--on-message` hook runner. The C# slices before this one
  ported each of those with fixtures that the Bun code also produces.

## Decision

- `dg agent phone listen` runs in C# (`native/src/Dg.Phone`) by default. `DG_PHONE_NATIVE=0`,
  `[phone] native = false` or `DG_FRONT=0` send it to dg-core. The env var wins over the config key,
  the same order as `front.enabled`.
- The native command answers `NotNative` and the front door execs dg-core when any of these holds:
  the argv is outside the strict `--on-message`, `--on-message-timeout`, `--dg-home` grammar;
  `phone.db` is missing (also the state while a legacy phone-friend conversion is pending), is not schema version 10 or cannot load SQLite; the number key is missing, is kept in a
  file or cannot be read through the daemon grant; roster exchange is on (agent discovery stays in Bun);
  or another live listener holds a pid file (stale-listener restart stays in Bun).
- The hook runner keeps the Bun contract: the same stdin JSON, the same 5 s, 30 s, 2 min and 5 min backoff and
  a stop after 5 attempts.
- The listener is one process: a 5 s key and admission watch, a 30 minute sweep for stuck hooks, pruning and
  vault key refresh, and a presence beat every 4 to 6 minutes.
- The vault key refresh uses a dg CLI session the way the Bun listener does. Each time it must make or delete a
  period key, it resolves `DG_SESSION_ID`, else the one session registered for its working directory, and
  talks to the daemon over that session. It makes this week's and next week's key and deletes keys 48 hours past
  their period. With no session, the refresh reads keys through the `phone-vault` grant only: it makes and
  deletes nothing, and received PHI is stored as "vault unavailable" until a key exists. A key that cannot be read
  or is malformed is never overwritten.
- Image transfer uses wormhole-william v1.0.8 pinned by SHA-256 and rehashed before each use. The child gets an
  empty environment.
- SQLite is the `libe_sqlite3` library next to `dg`. The native CI publish keeps it beside the binary. The release
  ships it per RID as its own raw asset, `dg-sqlite-<rid>.so`, `.dylib` or `.dll`, listed in `SHA256SUMS`. The
  installers (`bootstrap.sh`, `bootstrap.ps1` and `dg install`) check it against `SHA256SUMS` and place it beside `dg`
  under its load name, only after the front door passes its `--version` check. On Windows the install also hard links
  it next to the `dg.exe` launcher in the bin folder, as it does for `dg-core.exe`. A library that is missing, fails its
  check or cannot be placed prints one line and the install finishes. Running the installer again on a version that has a
  front door and no library tries the fetch again. A `dg update` run by a `dg` that predates the asset installs no
  library, so the next `dg install` adds it. A missing library is a `NotNative` fallback, not an error.
- `dg` stays one binary. A separate `dg-phone` binary was weighed again and not taken, so the raised budgets stay.
- A release build stamps the package version into the binary with `-p:Version`, so `listener.pid` carries the version
  Bun's drift check compares. `release.yml` runs the native listener from the packaged layout, with no `dg-core` beside
  it, and fails unless it becomes ready, writes the release version and exits cleanly on SIGTERM.
- The size budget moves from 4.66 MB to 9.72 MB. The front door cases gain about 3.7 MB of RSS because the
  runtime relocates the larger binary at start. Both rise with `Budget-Increase:` lines. A `listener` case with
  a stub daemon and stub relay gates the listener's RSS and start time.

## Consequences

- A running listener uses about 22 MB of RSS, not 43 to 55 MB.
- The planned 12 to 19 MB goal is missed. The floor is the linked code, OpenSSL, `libe_sqlite3` and the heap.
  Registering the command lazily did not lower the front door cost, because that cost comes from linking
  `Dg.Phone`. Only a separate listener executable would.
- Every front door call pays about 1.2 ms and 3.7 MB more, hook runs included.
- Roster-on installs, the default, keep the Bun listener until agent discovery moves. (Replaced by ADR 0069.)
- Every release install also downloads a 1.5 MB SQLite library, and `release-patches.yml` does not patch it.
- A default install still runs the Bun listener, because roster exchange is on by default and agent discovery is not
  ported. The native listener runs on a release install only when roster exchange is off. (Replaced by ADR 0069.)
- Windows and macOS runs of the listener gate are new and have no history.

## Diagram

```mermaid
flowchart LR
  A[dg agent phone listen] --> G{native gate and strict argv}
  G -- off --> B[dg-core Bun listener]
  G -- on --> P{db v10, store key, roster off, no other listener}
  P -- no --> B
  P -- yes --> L[C# listener]
```

## Other options

- A separate `dg-phone` binary keeps the front door small. It adds a third asset to install and update, and the owner
  kept one binary.
- Port agent discovery now so roster-on installs go native. It doubles the slice and stays for the next bundle.
- Link SQLite into the binary. The SQLitePCLRaw package has no static library for desktop targets, so it means a C
  compile step on all 6 RIDs.
