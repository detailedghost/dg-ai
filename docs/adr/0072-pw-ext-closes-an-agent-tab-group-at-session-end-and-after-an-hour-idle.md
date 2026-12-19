# pw --ext closes an agent tab group at session end and after an hour idle

Status: Accepted
Date: 2026-12-18
Topic: Skills

Related: this record replaces the "kept group" part of [ADR 0064](0064-pw-ext-keeps-one-tab-group-per-folder-and-agent-name-in-the-active-window.md).
The group key, the group label and the active window rule of ADR 0064 stay.

## Context

- Under ADR 0064, a session that ended left its group and tabs open. The next session with the same key took them back.
  A daily prune closed a group that no session took back for 7 days.
- In practice the groups piled up in the person's window after each session.
- A second group (" · 2") and a session with no group key were not kept and not closed. Nothing tracked them, so they
  stayed until the person closed them by hand.
- A session can also stay paired for hours with nothing running, and its group stays open the whole time.

## Decision

- When a session ends (close, disconnect, daemon switch, an unknown session), the extension closes its group. This
  applies to the primary group, a second group and a group with no key. The sites kept for the key are dropped.
- A group of a live session also closes after 60 minutes with no agent activity and no activity from the person in it.
  A `pw --ext` verb, an open or an adopt is agent activity. The person is active when a tab of the group is activated or
  loads a page. A session that is running a verb is skipped. An alarm checks every 5 minutes.
- The extension closes only the tabs the agent opened. The agent record lists them. Every other tab in the group (a
  tab handed over from the popup, a tab the person dragged in, a new tab made in the group) leaves the group and stays open.
- Stop closes the group too. The settings page has "Close the agent's tab group when I click Stop", on by default. Turned off, Stop leaves the group open and ungrouped tabs as before.
- After a reload, a recovered group starts a new idle clock.
- No new group is parked. Groups parked by older versions still drain through the popup, `pw --ext close --kept` and
  the 7-day prune, and those paths still close every tab of such a group.

## Consequences

- The person's window does not fill with old agent groups.
- A new session starts with a new group. It does not get the tabs or the allowed sites of an earlier session.
- A person never loses a tab that the agent did not open.
- A tab that a page of the agent opens by itself (a pop-up) is not on the list. It leaves the group and stays open.

## Diagram

```mermaid
flowchart TD
    E["session ends"] --> C["close the group"]
    I["60 min, no agent or person activity"] --> C
    C --> O{"tab on openedTabIds?"}
    O -->|yes| X["close the tab"]
    O -->|no| U["ungroup the tab, keep it open"]
    C --> S["drop the sites kept for the key"]
```

## Other options

- **Keep ADR 0064 and shorten the TTL.** Groups would still stay open between sessions, which is the complaint.
- **Close every tab in the group.** Simpler, but a person can drag a tab into the group or hand one over, and would lose it.
- **Keep only on an opt-in setting.** More code and a new config key for a resume that nobody asked to keep.

## References

- [pkg/extension/lib/background/agent-tabs.ts](../../pkg/extension/lib/background/agent-tabs.ts)
- [pkg/extension/lib/background/daemon-link.ts](../../pkg/extension/lib/background/daemon-link.ts)
- [docs/pw.md](../pw.md)
