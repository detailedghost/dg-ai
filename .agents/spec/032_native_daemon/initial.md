# C# stage 2, part 2: the daemon in C# — Initial Notes

## Purpose
Port all of pkg/dg-daemon, the serve path and every daemon CLI verb, from Bun to C# NativeAOT under native/src/Dg.Daemon inside the one dg binary. The native daemon is on by default at merge, with a Bun fallback, a hidden Bun one-shot for legacy start-time work and a breaker that returns to Bun after 3 failed native starts in 10 minutes. The daemon RAM budget is 30 MB, a hard gate (owner decision); work toward the 13-17 MB of ADR 0058 is a later follow-up. This is the last part of stage 2 of the staged C# port (spec 027, ADR 0058), after the phone listener (spec 031, ADR 0067).

## Scope
### Included
- `dg daemon serve` in C#: HTTP routes, /ws, /cli, sessions, relay, credentials, assets, jobs, services, dispatch, overwatch, local pages
- Every daemon CLI verb in C#: status, start, stop, restart, completion, autostart install, remove and status, origin show and clear, sessions clear, and job add, list, status, enable, setup, disable, start, stop, restart, update, remove and logs
- Gate DG_DAEMON_NATIVE and `[daemon] native`, default on; DG_FRONT=0 also opts out
- Hidden Bun one-shot before the bind for legacy start-time work, skipped by a version stamp; breaker to Bun after 3 failed native starts in 10 minutes; the Bun spawner starts the daemon through the front door
- daemon.db at schema 16 only in C#; a new database comes from a generated v16 snapshot; credentials.db version 1
- Hand-ported validators with shared golden fixtures in pkg/common/fixtures/daemon; pw-ext verb tables as data in pkg/common/data that both runtimes read
- Parity gate: the Bun specs that spawn the daemon run against the native binary on linux-x64 in CI
- Daemon state as immutable records; each change is a message record applied by a pure reducer; effects are records that a runtime runs in emission order
- Commander help and usage error text of every daemon verb in C#, byte for byte with Bun
- Daemon RSS hard gate of 30 MB on linux-x64
- RAM and size budgets, CI on 6 RIDs, release smoke, docs, ADR 0069
- One PR, slices built in sequence on one branch
- Runbook: new docs/runbooks/native-daemon.md — new gate, breaker and one-shot failure modes
### Excluded
- Legacy start-time work in C#: layout moves, keychain move, schema steps 1-15, jobs config migration, legacy session import, autostart unit rewrite, stop of the daemon of another home
- Any daemon.db or credentials.db schema change
- Any change to an HTTP route, a WebSocket frame or the relay contract
- Roster discovery (branch feature/native_phone_roster)
- dg-agent and dg-skills commands (stage 3)
- Removal of the Bun daemon code or of dg-core
- The browser extension, which stays TypeScript
- Edits to Dg.Phone and Dg.Hooks sources; a follow-up PR removes their copies after #305 and perf/native-listener-rss merge
- RAM work below the 30 MB budget, and a separate dg-daemon binary
