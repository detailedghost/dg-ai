---
covers: ["native/src/Dg.Phone/**","native/tests/Dg.Phone.Tests/**","native/budgets/**","scripts/native-listener-ram.ts","scripts/native-phone-smoke.ts","pkg/skills-cli/bootstrap.sh","pkg/skills-cli/bootstrap.ps1","pkg/skills-cli/src/install/front-door.ts","docs/phone.md"]
---

[ADR 0067](../../docs/adr/0067-the-phone-listener-runs-native.md)

- `dg agent phone listen` is native by default. `DG_PHONE_NATIVE=0`, `[phone] native = false` or `DG_FRONT=0` route it to dg-core.
- Print help and usage errors for `phone` words natively, as Bun prints them (spec 034 entry slice).
- Return `NotNative` for any argv outside `--on-message`, `--on-message-timeout`, `--dg-home`, for a `phone.db` newer than version 10, and when a legacy phone folder waits for conversion. Open a missing or older `phone.db` through the native schema runner ([ADR 0075](../../docs/adr/0075-phone-completes-its-move-to-c.md)).
- Return `NotNative` when the number key is missing or unreadable, or when another live listener exists. Load a number key kept in a file from its `keys.nsec` row ([ADR 0075](../../docs/adr/0075-phone-completes-its-move-to-c.md)). Roster exchange no longer falls back (ADR 0069).
- Keep the hook stdin JSON, the 5 s, 30 s, 2 min, 5 min backoff and the 5-attempt stop identical to Bun.
- Never raise `native/budgets/*.json` without a `Budget-Increase:` line. The `listener` RAM case must stay in `native-ram-budget.ts`.
- Release assets carry `dg-sqlite-<rid>.<ext>` per RID. Installers verify it against `SHA256SUMS` before placing it as `libe_sqlite3.so`, `libe_sqlite3.dylib` or `e_sqlite3.dll` beside `dg`, only after the front door runs. A failed fetch or check prints one line and never fails the install.
- Keep `dg` one binary. `native-phone-smoke.ts` in `release.yml` must keep running the listener from the packaged layout with no `dg-core`.
- Resolve the dg CLI session on every vault key make or delete, as `resolveCliSession` does. Never make a period key when a read failed or the stored value is malformed.
