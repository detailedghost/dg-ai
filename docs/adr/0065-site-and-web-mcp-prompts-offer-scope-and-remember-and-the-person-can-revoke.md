# Site and Web MCP prompts offer Scope and Remember, and the person can revoke

Status: Accepted (implemented in spec `030_ext_prompt_rework`)
Date: 2026-12-07
Topic: Skills

Related: [ADR 0045](0045-pw-ext-driving-banner-and-sites.md) (this record changes how long a site Allow lives),
[ADR 0046](0046-webmcp-approvals-apart-from-pw-ext.md) (this record replaces its single 30-day checkbox),
[ADR 0060](0060-pw-auto-mode-and-ext-verbs-for-the-real-browser.md) (this record turns the PHI checkbox into a card).

## Context

- A site Allow lived only for the session, and the kept list for a folder and agent name
  skipped PHI sites. The person could not keep an Allow for 30 days.
- A Web MCP approval had one "Remember for 30 days" checkbox. It always covered every agent.
- The site prompt had a PHI checkbox that the person could miss.
- A Deny gave the agent no reason. The agent could not tell why it was refused.
- A person could not take back a remembered site grant.

## Decision

Both prompts ask two separate questions. Scope is this session or all sessions. Remember is
until this session ends or 30 days. The four pairs mean:

- This session, until it ends: the session only.
- This session, 30 days: this folder and agent group for 30 days.
  With no group key the pair is off and the page cannot send it.
- All sessions, until it ends: every agent while the granting session lives.
- All sessions, 30 days: every agent for 30 days.

Remembered grants use one signed store, `grant-store.ts`, for sites and tools. Site grants have
their own storage key and nonce database. Old Web MCP entries still read as all sessions. Shared
grants live in `storage.session` and end with the granting session. A Stop clears them.

A remembered or shared PHI grant sets the session PHI flag, so page reads stay refused.

The PHI checkbox is now an option card: Allow, Allow (PHI) or Deny. A Deny can carry a reason.
The extension strips control characters, clips it to 300 characters, quotes it and appends it to
the refusal. With no reason the text does not change.

The grants panel in the popup and in Options lists each remembered site grant with its site,
scope, PHI flag and expiry. Revoke removes the entry and its nonce, so the next request asks again.

## Consequences

- **Good:** the person picks how wide and how long an Allow reaches, once.
- **Good:** the agent learns why a request was refused.
- **Good:** a person can undo a 30-day grant at any time.
- **Bad:** a 30-day all-sessions grant lets any agent use the site with no prompt until it expires
  or the person revokes it. PHI grants still refuse page reads.
- **Bad:** one store holds two kinds of grant, so its binding rules must stay exact.

## Diagram

```mermaid
flowchart LR
  R[Request] --> S{Session allowlist}
  S -- no --> H{Shared grant}
  H -- no --> G{Group grant}
  G -- no --> A{All-sessions grant}
  A -- no --> P[Prompt: card, Scope, Remember]
  S -- yes --> OK[Allow]
  H -- yes --> OK
  G -- yes --> OK
  A -- yes --> OK
  P --> OK
  Revoke[Revoke in panel] -.-> G
  Revoke -.-> A
```

## Other options

- Keep one checkbox and add a duration list. Rejected: scope and duration vary on their own.
- Store site grants as plain strings. Rejected: a page could forge or extend them.
- Show the reason only for sites. Rejected: every approval can be denied, so every one takes a reason.
