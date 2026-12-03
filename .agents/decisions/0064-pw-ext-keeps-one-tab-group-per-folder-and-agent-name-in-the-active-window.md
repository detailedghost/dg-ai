---
covers: ["pkg/extension/lib/background/agent-tabs.ts","pkg/extension/lib/background/pw-ext.ts","pkg/dg-daemon/src/server/connection.ts"]
---

[ADR 0064](../../docs/adr/0064-pw-ext-keeps-one-tab-group-per-folder-and-agent-name-in-the-active-window.md)

- Group key = first 16 hex of sha256(realpath cwd, NUL, agent name); sent as optional `groupKey`/`groupLabel` on session-adopt. Never send the raw cwd.
- Group title = `groupLabel`. On close, park only the primary group (title equals label) under `agentGroupParked:<key>`; bind on the next session takes it back, by id or by exact title.
- Never take a group a live session owns. A second live session with the same key gets `<label> · 2` and is not parked.
- Allowed sites park per key on close (`pwExtGroupSites:<key>`), replacing the old list, and merge into the next session; a Stop parks an empty list.
- No agent window. New agent tabs open with `active: false` in the last-focused normal window; create a window only when none exists. Refuse mailbox urls before opening.
- forget starts the record drop in the same step it snapshots the record, so ended-session checks see it gone at once.
