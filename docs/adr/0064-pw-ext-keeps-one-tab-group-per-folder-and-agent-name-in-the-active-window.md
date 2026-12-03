# pw --ext keeps one tab group per folder and agent name, in the active window

Status: Accepted (implemented in spec `028_pw_ext_tab_group_reuse`)
Date: 2026-12-02
Topic: Skills

Related: [ADR 0060](0060-pw-auto-mode-and-ext-verbs-for-the-real-browser.md) (this record replaces its
agent window rule), [ADR 0045](0045-pw-ext-driving-banner-and-sites.md).

## Context

- Each `dg agent start` makes a new session id. The extension saved an agent's tab group under that id only.
- `dg agent close` deleted that record. The group and its tabs stayed open, but the next session could not find
  them. `pw --ext tabs` said "This agent has no tab yet", and a person lost an open email draft.
- The group title ended with part of the session id, so the title changed every time too.
- ADR 0060 gave each session its own separate, unfocused agent window. Every new session opened one more window.
  The person wants the agent's tabs in the window they already use.

## Decision

- The daemon sends a group key with each session: a short hash of the real folder path and the agent name.
  The extension never gets the folder path itself. It also sends a label: "agent name · folder name".
- The group title is that label. It stays the same from session to session.
- When a session closes, its group and tabs stay open, and the extension remembers the group under the key.
- The next session with the same key takes the group back. After a browser restart, it finds the group by
  its title.
- Two sessions that run at the same time with the same key do not share tabs. The second one gets its own
  group, titled with "· 2", and that group is not kept.
- The sites a person allowed are kept under the key too, so the next session does not ask again. A Stop
  clears them.
- There is no separate agent window. A new agent tab opens in the background in the last window the person
  used. A new window opens only when no normal window is open. This replaces the agent window rule of ADR 0060.

## Consequences

- An agent picks up where it stopped: same tabs, same group, same allowed sites.
- The person keeps one window. Their own tab keeps focus when the agent opens a tab.
- Allowed sites now last across sessions for the same folder and agent name, not one session. A Stop still
  ends them.
- The agent's tabs share a window with the person's tabs. The agent still acts only on tabs in its own group.

## Diagram

```mermaid
sequenceDiagram
    participant A as dg agent
    participant D as daemon
    participant E as extension
    A->>D: start (folder, agent name)
    D->>E: session-adopt with group key and label
    E->>E: take back the group kept under the key, if any
    A->>E: pw --ext new url
    E->>E: open a background tab in the active window, in the group
    A->>D: close
    D->>E: session-closed
    E->>E: keep the group and allowed sites under the key
```

## Other options

- Key the group by folder only: two different agents in one folder would share tabs.
- Keep the separate agent window: it opens a new window for every session, which the person did not want.
