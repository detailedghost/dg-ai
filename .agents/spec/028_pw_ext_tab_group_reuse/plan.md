---
feature: "pw --ext tab group reuse across sessions, in the active window"
feature_snake_case: pw_ext_tab_group_reuse
date: "2026-12-02"
version: "1.0"
status: complete
current_slice: 0
pr_strategy: single
slices:
  - id: 1
    name: "group-key"
    depends_on: []
    files: ["pkg/dg-daemon/src/server/connection.ts", "pkg/common/src/chat-format.ts", "pkg/common/src/group-key.ts", "pkg/dg-daemon/__tests__/server/session-adopt-group-key.spec.ts", "pkg/common/__tests__/group-key.spec.ts"]
    agents:
      primary: dg:js
  - id: 2
    name: "group-records-survive-close"
    depends_on: [1]
    files: ["pkg/extension/lib/background/agent-tabs.ts", "pkg/extension/lib/background/daemon-link.ts", "pkg/extension/lib/background/dialog-shim.ts", "pkg/extension/lib/background/site-allow*.ts", "pkg/extension/__tests__/agent-tabs*.spec.ts", "pkg/extension/__tests__/daemon-link*.spec.ts", "pkg/extension/__tests__/site-allow*.spec.ts"]
    agents:
      primary: dg:js
  - id: 3
    name: "active-window-background-tab"
    depends_on: [2]
    files: ["pkg/extension/lib/background/pw-ext.ts", "pkg/extension/lib/background/agent-window.ts", "pkg/extension/lib/background/site-allow-prompt.ts", "pkg/extension/__tests__/agent-window*.spec.ts", "pkg/extension/__tests__/pw-ext-background.spec.ts", "docs/pw.md", "docs/adr/**", ".agents/decisions/**"]
    agents:
      primary: dg:js
execution:
  profile: balance
permissions:
  run_commands: true
  git_push: true
  gh_pr_create: true
  auto_cleanup_worktree: true
  slice_commits: true
  housekeeping_commit: true
worktree:
  pr_url: https://github.com/detailedghost/dg-ai/pull/272
---

# pw --ext tab group reuse across sessions, in the active window

## Purpose
A pw --ext tab group survives dg agent close. The next dg agent start in the same folder with the same agent name adopts its open tabs, so pw --ext tabs lists them. New agent tabs open in the background in the active window, not in a separate agent window.

## Scope
### Included
- A stable group key (cwd + agent name) sent by the daemon on session-adopt
- Extension group records keyed by group key that survive close, adoption on start, and recovery by title after a browser restart
- Site allowlist kept per group key
- No separate agent window; background tab in the last-focused normal window
- A paired ADR that replaces the window rule of ADR 0060, and docs/pw.md
### Excluded
- type or press after click, snapshot depth and modals, contenteditable fill, the 25 MiB upload cap, eval under CSP, goto and -s docs

### Slice 1 — group-key

#### Engineering
- [ ] Add optional groupKey and groupLabel to SessionBootstrap and the session-adopt frame
- [ ] groupKey is the first 16 hex characters of sha256(realpath cwd + NUL + agentIdentity); the raw cwd is never sent
- [ ] groupLabel is '<agentIdentity> · <basename(cwd)>', cut to 33 characters

#### Testing Criteria
##### Contracts
- [ ] Contract: the same realpath cwd and agent name give the same groupKey
- [ ] Contract: a different agent name or a different cwd gives a different groupKey
- [ ] Contract: a symlinked cwd gives the same groupKey as its realpath
- [ ] Contract: session-adopt carries groupKey and groupLabel; the frame stays valid without them

#### Acceptance Criteria
- [ ] Given two starts in one folder with one agent name, when the extension adopts each session, then both carry the same groupKey

### Slice 2 — group-records-survive-close

#### Engineering
- [ ] Store the group record as agentGroup:<groupKey> in storage.local with groupId, windowId, title, color and ownerSessionId
- [ ] Keep a session id to groupKey map; close clears the owner and keeps the group, its tabs and the record
- [ ] On adopt, take a live group, or find a stale one by title; else start empty
- [ ] The title is the stable groupLabel; a second live session with the same key gets its own group titled with ' · 2' and no record
- [ ] Keep the site allowlist per groupKey

#### Testing Criteria
##### Contracts
- [ ] Contract: start, new, close, start gives a tabs list with the old tab
- [ ] Contract: a closed tab leaves the list
- [ ] Contract: after a browser restart with a new group id, the group is found again by title
- [ ] Contract: two concurrent sessions with one key share no tab
- [ ] Contract: a site allowed in session A needs no prompt in session B with the same key, and still prompts under another key

#### Acceptance Criteria
- [ ] Given open tabs from a closed session, when a new session with the same key starts, then pw --ext tabs lists them

### Slice 3 — active-window-background-tab

#### Engineering
- [ ] openInGroup always uses agentTabs.open; the first tab of a key opens in the last-focused normal window with active false
- [ ] siteAllow.openSite navigates the new group tab, not an agent window
- [ ] Remove agent-window.ts and its wiring if nothing else uses it
- [ ] Write a paired ADR that replaces the window rule of ADR 0060, and update docs/pw.md

#### Testing Criteria
##### Contracts
- [ ] Contract: with one focused normal window, new adds a background tab to the group in that window; the window count and the active tab do not change
- [ ] Contract: with no normal window, new creates one
- [ ] Contract: a cross-site redirect is refused with a clear error and no agent-window poll

#### Acceptance Criteria
- [ ] Given an active browser window, when an agent runs pw --ext new, then no new window opens and the user's tab keeps focus

## Slice Summaries
Slice 1 (b22fc6a): the daemon sends optional groupKey (sha256 of realpath cwd, NUL, agent name; 16 hex) and groupLabel on session-adopt.
Slice 2 (a6d87bb): the extension binds sessions to the key, parks the primary group and kept sites on close, and adopts them on the next start (by id, or by exact title after a restart).
Slice 3 (97b5600): no agent window; background tab in the last-focused normal window; resize refuses in a shared window; ADR 0064.
Review 1 (038d3d4): PHI sites not carried, safe title fallback, shim on adopted tabs, bind before adopt, Stop hands back, caps.
Review 2 (2d47d52): close ordered before the next bind, a failed adopt unbinds, cap ties, docs.

## Agent Notes

## Issues Remediation
