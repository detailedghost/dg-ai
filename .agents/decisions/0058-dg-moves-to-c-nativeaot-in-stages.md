---
covers: ["native/**","pkg/launcher/**","scripts/ram-budget.ts"]
---

[ADR 0058](../../docs/adr/0058-dg-moves-to-c-nativeaot-in-stages.md)

- In native/, a group project references only Dg.Core and registers through one static `DaemonCommands.Create(...)`-style factory in `CompositionRoot.Commands()` (#301; see ADR 0070 in [0070](../../docs/adr/0070-the-daemon-runs-native.md)).
- No reflection: System.Text.Json source generation, [GeneratedRegex], [LoggerMessage], the binding source generator.
- Any IL2xxx or IL3xxx warning fails the build.
- config.toml is the only user config; no appsettings.json, launchSettings, .env or JSON providers.
- Every native command keeps a parity fixture that also runs through the Bun dg. Phone is the exception: frozen golden fixtures replace the Bun parity run (see [0075](../../docs/adr/0075-phone-completes-its-move-to-c.md)).
- Never raise a budget JSON without a `Budget-Increase:` line in the PR body.
