# The daemon runs native

Status: Accepted (implemented in spec `032_native_daemon`)
Date: 2026-12-15
Topic: Platform

Related: [ADR 0058](0058-dg-moves-to-c-nativeaot-in-stages.md) (this record ends its stage 2) and
[ADR 0067](0067-the-phone-listener-runs-native.md) (the first part of stage 2, the phone listener).
Changes: [ADR 0018](0018-channel-review-state-in-daemon-db.md) in part (who creates `daemon.db` and how a schema step lands).

## Context

- The Bun daemon runs all day, once per person. Its RAM budgets are 38.5 MB idle and 40.7 MB with 15 jobs
  (`scripts/ram-budgets.json`).
- Stage 1 of ADR 0058 gave dg a C# front door. ADR 0067 moved the phone listener. The daemon was the last
  long-running Bun process.
- The daemon serves HTTP, `/ws` and `/cli`, sessions, the relay, credentials, assets, jobs, services, dispatch,
  overwatch and the local pages. It also owns every `dg daemon`, `dg job` and `dg autostart` verb.
- Old homes still need Bun work at start: the legacy layout move, schema steps below 16, the jobs config move and the
  stop of a daemon of another state folder.

## Decision

- `dg daemon serve` and every daemon verb run in C# (`native/src/Dg.Daemon`) inside the one `dg` binary.
- **Gate.** The daemon is native by default. `DG_DAEMON_NATIVE=0`, `[daemon] native = false` (`daemon.native`) or
  `DG_FRONT=0` send it to dg-core. The env var wins over the config key.
- **One-shot.** Before any key or store work and before the bind, native serve can run the hidden Bun one-shot
  `dg-core daemon __prestart` under `<stateDir>/native-prestart.lock`. The one-shot does the legacy start work and
  writes the stamp `<daemonDir>/native-prestart.json` with `{version, schema}`.
- **Stamp and its four checks.** The one-shot runs when the stamp is missing, unreadable or names another version or
  schema, and also when one of four checks holds: `daemon.db` is below 16; `config.json` has no `jobsVersion` of 2 or
  more; `active-daemon.json` names a live daemon of another state folder; or a legacy source folder exists beside its
  new place. In the last case each daemon verb but `completion` also runs in dg-core.
- **Breaker.** `<daemonDir>/native-starts.json` keeps the start times of native serve. Three starts inside 600 s open
  the breaker, and the daemon then starts in Bun. It is a latch: the window only opens it. A new dg version,
  `DG_DAEMON_NATIVE=1` or a native start that writes its pid file closes it.
- **Schema rule (change to ADR 0018).** C# knows `daemon.db` at v16 only. It creates a new `daemon.db` from the
  generated v16 snapshot (`pkg/common/data/daemon-schema-v16.sql`) and sets `user_version` 16. A file below 16 goes
  to the one-shot; a file above 16 stops serve with exit 1. Each later schema step lands in both runtimes in one PR.
  ADR 0018 is Deprecated and stays as written; it links here.
- **One project.** `Dg.Daemon` is one library with area folders and one test project. It registers through the
  static `DaemonCommands.Create(...)` in `CompositionRoot.Commands()`, the pattern of #301, not through `AddX()` on
  IServiceCollection.
- **Messages and a pure reducer.** Daemon state is one immutable record. Each change is a message record. The pure
  `RootReducer.Reduce(state, message)` returns the new state and a list of effect records. A reducer reads no clock,
  random source, file, socket or database.
- **Scope rule K1.** The reducer model binds the serve process after its runtime starts. It does not bind the start
  sequence (gate, breaker, prestart, one-shot), the CLI verbs, the Dg.Core helpers or the wire validators.
- **Effects in emission order.** The runtime takes one message at a time and runs its effects in the order they were
  made. The turn is depth-first, so one turn matches one Bun run-to-completion step.
- **C# idiom rule.** C# 14 with sealed records for state, messages, effects, frames and config. The resolutions: a
  key, token or credential is a `Secret` with a redacting `ToString`; payload bytes are `ReadOnlyMemory<byte>`;
  sockets, timers and SQLite statements are sealed resource classes outside the state; there is no reflection and no
  `System.Text.RegularExpressions` in `Dg.Daemon`.
- **Host (D5).** A Linux `HttpListener` answered 404 itself for a bad Host header, before app code could see it. So
  the daemon uses its own `SocketHost` over sockets, not HttpListener and not Kestrel.
- **Budget.** The daemon peak RSS budget is 30 MB, a hard gate on linux-x64 for the `daemon idle` and
  `daemon with 15 jobs` cases (`native/budgets/native-daemon-ram-linux-x64.json`). Growth may be 4.31 MB idle and
  1 MB with 15 jobs. The weekly budget-lower job can lower the peak to the measured value.
- `release.yml` starts the daemon from the release pair layout on all 6 platforms, once native and once with
  `DG_DAEMON_NATIVE=0`, and fails unless the right program (`dg` or `dg-core`) serves the release version.

## Consequences

- Measured in CI run 49695236332 on linux-x64, the native daemon peaks at 26.1 MB idle and 29.2 MB with 15 jobs,
  against the Bun daemon budgets of 38.5 MB and 40.7 MB. The `dg` binary is 14,887,536 bytes raw and 5,657,371
  bytes after zstd.
- The 13 to 17 MB goal of ADR 0058 is not met yet. Work to lower the daemon RSS is a later follow-up.
- Every schema step after v16 costs a change in both runtimes and a new snapshot in the same PR.
- An old home pays one Bun one-shot at its first native start. A legacy folder beside its new place makes every start
  pay it, until the folder is removed (`dg doctor` names it).
- A missing `libe_sqlite3` beside `dg` or an unknown `TZ` sends the daemon to dg-core.
- An older dg whose Bun `stop --force` does not know the native daemon refuses to stop it.

## Diagram

```mermaid
flowchart LR
  A[dg daemon serve] --> G{gate on and breaker closed}
  G -- no --> B[dg-core Bun daemon]
  G -- yes --> S{stamp current and four checks clear}
  S -- no --> O[Bun one-shot, then stamp]
  O --> N[C# daemon]
  S -- yes --> N
```

## Other options

- Two projects, a server and a client: the verbs and the server share the job config parsers, the wire types and the
  paths.
- A single-thread executor with ordinary async handlers: less code, but state changes are not data that a test can
  compare. The owner refused it.
- A stamp alone with no checks: a new `config.json` breaks each job verb, and a `DG_HOME` change leaves two daemons.
- A budget from the first measurement plus slack: replaced by the owner's 30 MB hard gate.
- A separate `dg-daemon` binary: not taken, so `dg` stays one binary.

## Amended 2027-01-01: memory limits move in steps of 10 MB

The owner decided that every memory limit is a multiple of 10 MB and that each raise needs approval. So
the `daemon with 15 jobs` peak limit is now 40 MB, and `daemon idle` stays at 30 MB. The weekly lowering
keeps the same steps. The growth limits do not change.
