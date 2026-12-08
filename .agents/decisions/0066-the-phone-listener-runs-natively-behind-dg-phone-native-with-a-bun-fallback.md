---
covers: ["native/src/Dg.Phone/**","native/tests/Dg.Phone.Tests/**","native/budgets/**","scripts/native-listener-ram.ts","docs/phone.md"]
---

[ADR 0066](../../docs/adr/0066-the-phone-listener-runs-natively-behind-dg-phone-native-with-a-bun-fallback.md)

- `dg agent phone listen` is native by default. `DG_PHONE_NATIVE=0`, `[phone] native = false` or `DG_FRONT=0` route it to dg-core.
- Return `NotNative` for any argv outside `--on-message`, `--on-message-timeout`, `--dg-home`, and for a missing or non-v10 `phone.db`.
- Return `NotNative` when the number key is missing, kept in a file or unreadable, when roster is on, or when another live listener exists.
- Keep the hook stdin JSON, the 5 s, 30 s, 2 min, 5 min backoff and the 5-attempt stop identical to Bun.
- Never raise `native/budgets/*.json` without a `Budget-Increase:` line. The `listener` RAM case must stay in `native-ram-budget.ts`.
- Resolve the dg CLI session on every vault key make or delete, as `resolveCliSession` does. Never make a period key when a read failed or the stored value is malformed.
