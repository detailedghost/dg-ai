---
covers: ["pkg/extension/lib/background/agent-tabs.ts","pkg/extension/lib/background/pw-ext.ts","pkg/extension/lib/background/session-control.ts","pkg/dg-daemon/src/server/connection.ts"]
---

[ADR 0064](../../docs/adr/0064-pw-ext-keeps-one-tab-group-per-folder-and-agent-name-in-the-active-window.md)

- Group key = first 16 hex of sha256(realpath cwd, NUL, agent name); sent as optional `groupKey`/`groupLabel` on session-adopt. Never send the raw cwd.
- Bind before adopt, so the first `open` already uses the label title. Sync the dialog shim on every adopted tab.
- Group title = `groupLabel`, which is `<friendly name> · <folder>`; the friendly name is per session, the key is not. On close, park only the primary group (a binding that is not `secondary`) under `agentGroupParked:<key>`; keep at most 50, oldest out. An adopting session retitles the parked group with its own label.
- Adopt a parked group by id only while its title still matches; a renamed group is the person's. Fall back to title only when the id is gone, exactly one unowned normal-window group matches, and no other key parked that title.
- Never take a group a live session owns. A second live session with the same key is marked `secondary` on its binding, keeps its own label (`· 2` only if titles collide), and is not parked. Only primary bindings count when a new session joins a live key. At most one live primary exists per key at any time. When the primary ends or closes its group, one live secondary (preferring one that owns a group) becomes primary, once. A secondary never adopts a parked group while another live primary exists. A Stop hands the group back (`forget keep: false`), never parks it.
- Kept sites per key (`pwExtGroupSites:<key>`): written on close by the primary session only, minus PHI-flagged sites; at most 50 lists; a Stop clears the key's list at once.
- No agent window. New agent tabs open with `active: false` in the last-focused normal window; create a window only when none exists. Refuse mailbox urls before opening. `resize` refuses a window that also holds the person's tabs.
