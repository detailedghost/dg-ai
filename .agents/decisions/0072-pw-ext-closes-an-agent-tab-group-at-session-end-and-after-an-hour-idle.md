---
covers: ["pkg/extension/lib/background/agent-tabs.ts","pkg/extension/lib/background/daemon-link.ts","pkg/extension/lib/background/pw-ext.ts"]
---

[ADR 0072](../../docs/adr/0072-pw-ext-closes-an-agent-tab-group-at-session-end-and-after-an-hour-idle.md)

- Every session end path goes through `forgetAgentTabs`, which closes the group (`closeGroup`) and drops the kept sites. Never park at session end.
- A live group closes after 60 minutes with no agent verb and no tab activation or page load in it. Skip busy sessions. Stamp a record with no time; never close it.
- Close only `openedTabIds`. Ungroup every other tab in the group. Never close a tab the agent did not open.
- A recovered record gets `lastActiveAt = now()`.
- Parked groups from older versions keep close-all behavior in the prune and in `close --kept`.
