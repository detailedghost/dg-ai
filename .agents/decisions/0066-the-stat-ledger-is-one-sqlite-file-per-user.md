---
covers: ["pkg/skills-cli/src/stat/**","pkg/common/src/session-id.ts","pkg/skills-cli/src/bg/**"]
---

[ADR 0066](../../docs/adr/0066-the-stat-ledger-is-one-sqlite-file-per-user.md)

- The stat ledger is `<state>/stat/stat.db`, one per user; open it only through `openLedger` and write only inside `withWrite` (an immediate transaction).
- Resolve the session with `resolveSession` from `@dg/common`; never read the harness variables directly in stat or bg code.
- Schema steps in `pkg/skills-cli/src/stat/schema.ts` are additive only; never change or drop a column or a CHECK.
- A newer database (`ForwardOnlyVersionError`) gets one stderr line, exit 0 and no write.
- `--json` keeps the legacy fields (`open`, `done`, `owner`, `status`, `children`, `total`) that `/dg:walk stat` reads.
- Keep `stat/stat.db*` on both TTL skip lists (`daily-prune.ts` and `TtlPruner.cs`).
