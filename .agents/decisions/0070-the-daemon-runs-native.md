---
covers: ["native/src/Dg.Daemon/**","native/tests/Dg.Daemon.Tests/**","native/budgets/native-daemon-ram-linux-x64.json","pkg/common/data/daemon-schema-v16.sql","pkg/common/fixtures/daemon/**","pkg/dg-daemon/src/prestart.ts","scripts/daemon-*.ts","scripts/native-daemon-*.ts","docs/runbooks/native-daemon.md"]
---

[ADR 0070](../../docs/adr/0070-the-daemon-runs-native.md)

- The daemon and every daemon verb run in `native/src/Dg.Daemon`, inside the one `dg` binary.
- `DG_DAEMON_NATIVE=0`, `daemon.native = false` or `DG_FRONT=0` route to dg-core. The env var wins.
- Run the Bun one-shot `daemon __prestart` before any key or store work when the stamp `native-prestart.json` is not current, or when one of the four checks holds (db below 16, no `jobsVersion` 2, a live daemon of another state folder, a legacy folder beside its new place).
- The breaker `native-starts.json` opens after 3 starts in 600 s and stays open until a new version, `DG_DAEMON_NATIVE=1` or a start that writes its pid file.
- C# creates `daemon.db` from the v16 snapshot only and sets `user_version` 16. Land every later schema step in both runtimes in one PR. This changes ADR 0018.
- Register through `DaemonCommands.Create(...)`. Never add `AddX()` on IServiceCollection.
- Daemon state is sealed records. Each change is a message record through the pure `RootReducer`; effects run in emission order (rule K1 limits this to the serve runtime).
- Keep keys, tokens and credentials in `Secret`. No reflection and no `System.Text.RegularExpressions` in `Dg.Daemon`.
- Keep the peak gates: 30 MB for `daemon idle`, 40 MB for `daemon with 15 jobs`. The owner approves each raise, one 10 MB step at a time, with a `Budget-Increase:` line.
- `release.yml` must keep both daemon smoke steps (`scripts/native-daemon-smoke.ts`) in the pair layout on all 6 platforms.
- This ends stage 2 of [ADR 0058](../../docs/adr/0058-dg-moves-to-c-nativeaot-in-stages.md), after [ADR 0067](../../docs/adr/0067-the-phone-listener-runs-native.md).
