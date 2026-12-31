---
title: Native daemon
purpose: Tell which runtime runs the dg daemon, opt out of the native daemon, and fix a daemon that runs on Bun when it should run native.
owner: dg maintainers
last_verified: 2026-12-15
tags:
  - team:dg
  - component:daemon
  - type:cli
---

# Native daemon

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

`dg daemon serve` and every `dg daemon`, `dg job` and `dg autostart` verb run in C# inside the `dg` front door. Every dg install with a front door uses it. The Bun daemon in `dg-core` stays as the fallback. See [ADR 0070](../adr/0070-the-daemon-runs-native.md).

Before the native daemon binds its port, it can run a hidden Bun one-shot, `dg-core daemon __prestart`. The one-shot does the start work that only Bun knows: the legacy folder move, old schema steps, the jobs config move and the stop of a daemon of another state folder. It then writes a stamp, so the next start skips it.

## Config and secrets

| Name | Kind | Lives in | Controls |
|---|---|---|---|
| `DG_DAEMON_NATIVE=0` | Env var | The shell | Runs the Bun daemon and Bun daemon verbs for this shell. |
| `DG_DAEMON_NATIVE=1` | Env var | The shell | Forces the native daemon and closes an open breaker. |
| `daemon.native` | Setting | `config.toml` | `false` runs the Bun daemon for good. The env var wins over it. |
| `DG_FRONT=0` | Env var | The shell | Sends every command, the daemon too, to dg-core. |
| `<daemonDir>/native-prestart.json` | Stamp | The state folder | `{version, schema}` written by the one-shot. |
| `<daemonDir>/native-starts.json` | Breaker file | The state folder | Start times of native serve and the breaker latch. |
| `<stateDir>/native-prestart.lock` | Lock file | The state folder | One one-shot at a time. |

`<daemonDir>` is `<state>/daemon`, for example `~/.local/state/dg/daemon` on Linux. No secret lives in these files.

## Deploy

The release ships the native daemon in `dg`. It needs `dg-core` and the SQLite library (`libe_sqlite3.so`, `libe_sqlite3.dylib` or `e_sqlite3.dll`) beside `dg`. `dg install` places both. Restart the daemon after an update: `dg daemon restart`.

## Verify

1. Run `dg daemon status`. It prints the daemon JSON with `versions.package`.
2. Read the pid from the pid file `<daemonDir>/daemon.pid` (the `pid` key).
3. Check the image name of that pid:
   - Linux: `readlink /proc/<pid>/exe` ends in `/dg` for native and `/dg-core` for Bun.
   - macOS: `ps -o comm= -p <pid>` prints the path of `dg` or `dg-core`.
   - Windows: `tasklist /FI "PID eq <pid>"` lists `dg.exe` or `dg-core.exe`.

The release smoke `scripts/native-daemon-smoke.ts` does the same check on all 6 platforms.

## Operate

- **Opt out for one shell:** `DG_DAEMON_NATIVE=0 dg daemon restart`.
- **Opt out for good:** set `daemon.native = false` in `config.toml`, then run `dg daemon restart`.
- **Opt back in:** unset `DG_DAEMON_NATIVE`, set `daemon.native` to `true`, then `dg daemon restart`.
- **Breaker:** each native start writes its start time to `native-starts.json` and clears it once the pid file is written. Three start times inside 600 s open the breaker, and dg then starts the Bun daemon. The breaker is a latch: it stays open after the 600 s pass. It closes on a new dg version, on a start with `DG_DAEMON_NATIVE=1`, or on a native start that writes its pid file. To close it by hand, run `DG_DAEMON_NATIVE=1 dg daemon restart`.
- **Stamp:** `native-prestart.json` names the dg version and schema that the one-shot saw. To force the one-shot again, stop the daemon, remove `native-prestart.json`, then start the daemon. dg writes it again.
- **RAM budget:** CI gates the native daemon on linux-x64 at 30 MB peak RSS idle and 31 MB with 15 jobs (`native/budgets/native-daemon-ram-linux-x64.json`). The weekly `budget-lower` workflow lowers each peak to the measured value plus 5 percent, so after its first run the gates can be lower. A pull request that goes over it needs a `Budget-Increase:` line.

## What to do on errors

| Symptom | Cause | Fix |
|---|---|---|
| The daemon runs as `dg-core` with no opt-out set | The breaker is open, a check below sent it to Bun, or `DG_FRONT=0` is set. | Read `native-starts.json`, then work down this table. |
| A start fails with `dg daemon:` and a one-shot error | The Bun one-shot failed. A one-shot failure is not a failed native start for the breaker. | Run `DG_DAEMON_NATIVE=0 dg daemon serve` to see the Bun error, fix it, then start again. |
| `dg daemon serve` gives exit 78 | The one-shot found two daemon folders that hold data. Native serve exits with the exit code of a failed one-shot. | See [Two daemon folders hold data](../install.md#two-daemon-folders-hold-data). |
| `dg daemon serve`, `dg daemon start` or a daemon verb gives exit 127 with `dg-core not found` | `dg-core` is not beside `dg`. Native serve needed the Bun one-shot, or the gate sent the verb to Bun. | Run `dg install` to put `dg-core` back. |
| The daemon always runs on Bun after an update | `libe_sqlite3` is missing beside `dg`, so the native daemon steps aside. | Run `dg install` again. It fetches the library. |
| The daemon always runs on Bun on one machine | `TZ` names a zone that .NET cannot resolve, so the native daemon steps aside. | Set `TZ` to an IANA zone, such as `America/New_York`, or unset it. |
| Each start runs the one-shot, and each daemon verb runs in dg-core | A legacy folder (for example under `~/.dg`) exists beside its new place. This is the fourth check. | Run `dg doctor install`. Its `layout` check names the folder. Compare the two copies, then move or remove the legacy folder. The home then takes the native path again. |
| An older dg says the daemon is not its own and `stop --force` refuses it | A second install of an older version: its Bun `stop --force` does not know the native `dg daemon serve` command line. | Stop the daemon with the newer `dg daemon stop`, or update the older install. |
| `stamp version none` or `stamp version <x>` in a start error | The one-shot did not write the stamp for this version. | Remove `native-prestart.json` and start again. If it fails again, run the Bun daemon and file a bug. |

## Roll back

Set `daemon.native = false` and run `dg daemon restart`. Bun still reads and writes the same `daemon.db` at schema 16, so no data moves. To roll back the whole front door, see [Roll back](../install.md#roll-back).

## FAQ

**Does the native daemon change my data?** No. Both runtimes use the same `daemon.db`, `credentials.db` and config files. C# creates a new `daemon.db` at schema 16 from the same snapshot Bun uses. The one exception is the credential move into `dg.db` (`db.migrate`, on by default), which the one-shot runs; see the [dg.db runbook](dg-db.md).

**Why does a RAM gate measure Bun?** A `dg` copied alone has no `libe_sqlite3` and no `dg-core` beside it, so the daemon falls back. Measure the layout and check `/proc/<pid>/exe`.

## Owners

dg maintainers.
