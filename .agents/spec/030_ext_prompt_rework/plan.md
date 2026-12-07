---
feature: "Extension site and approval prompts (prototype N)"
feature_snake_case: ext_prompt_rework
date: "2026-12-07"
version: "1.0"
status: draft
current_slice: 3
pr_strategy: single
slices:
  - id: 1
    name: "grant-model"
    depends_on: []
    files: ["pkg/extension/lib/background/grant-store.ts", "pkg/extension/lib/background/site-allow-prompt.ts", "pkg/extension/lib/background/approval.ts", "pkg/extension/lib/background/webmcp-approval.ts", "pkg/extension/lib/background/session-control.ts", "pkg/extension/lib/background/pw-ext.ts", "pkg/extension/lib/background/daemon-link.ts", "pkg/extension/__tests__/grant-store.spec.ts", "pkg/extension/__tests__/site-allow-prompt.spec.ts", "pkg/extension/__tests__/webmcp-approval.spec.ts", "pkg/extension/__tests__/unmask-approval.spec.ts", "pkg/extension/__tests__/pw-ext-site-answer.spec.ts"]
    agents: '{"primary":"dg:js","qa":["dg:qa-code","dg:security"],"confidence":"high"}'
  - id: 2
    name: "prompt-pages"
    depends_on: [1]
    files: ["pkg/extension/entrypoints/site-allow/**", "pkg/extension/entrypoints/approve/**", "pkg/extension/entrypoints/prompt.css", "pkg/extension/lib/features/prompt-page.ts", "pkg/extension/__tests__/approve-page.spec.ts", "pkg/extension/__tests__/site-allow-page.spec.ts"]
    agents: '{"primary":"dg:js","qa":["dg:qa-code","dg:design"],"confidence":"high"}'
  - id: 3
    name: "revoke-docs-adr"
    depends_on: [1]
    files: ["pkg/extension/lib/features/webmcp-grants.ts", "pkg/extension/lib/features/popup.ts", "pkg/extension/entrypoints/options/**", "pkg/extension/__tests__/webmcp-grants-panel.spec.ts", "pkg/extension/__tests__/popup.spec.ts", "docs/pw.md", "docs/webmcp.md", "docs/adr/**", ".agents/decisions/**"]
    agents: '{"primary":"dg:js","qa":["dg:lore"],"confidence":"high"}'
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
  pr_url: https://github.com/detailedghost/dg-ai/pull/285
---

# Extension site and approval prompts (prototype N)

## Purpose
Build the approved prototype N for the extension's site-allow and approval prompt windows. Replace the PHI checkbox with option cards, add independent Scope and Remember choices with a remembered grant model for sites and Web MCP tools, send an optional deny reason back to the agent, and let the person revoke remembered site grants.

## Scope
### Included
- Grant model and storage for the four Scope x Remember combinations, for sites (with PHI carry-over) and Web MCP tools
- Deny reason appended to the agent's refusal text
- Site-allow and approve pages rebuilt in the N design; window sizes 480x600 and 460x560
- The other approvals (values, unmask, password fill, trusted input) use the N layout without duration controls
- Revoke for remembered site grants in the existing grants panel
- docs/pw.md, docs/webmcp.md, and an ADR amending 0045, 0046 and 0060
### Excluded
- Duration choices on the other approvals
- Changes to [pw] phi_sites config enforcement
- Local (non-ext) pw mode

### Slice 1 — grant-model

#### Engineering
- [x] Generalize the signed 30-day store from createRememberedWebMcpGrants into grant-store.ts: entries {kind site|tool, scope all|group, groupKey?, site, tool?, phi?, approvedAt, expiresAt, nonce, mac}; keep the HMAC, nonce and live() checks
- [x] Web MCP keeps its storage key; old entries read as scope all; site grants use a new key
- [x] Shared session grants (all sessions, until this session ends) in storage.session under sharedGrants:<grantingSid>, cleared on session end
- [x] Site check order: session allowlist, shared grants, remembered group scope (via pwExtSessionKey link), remembered all scope; a PHI grant sets the session PHI flag
- [x] Same check order for Web MCP tool approvals
- [x] Answer message {choice allow|phi|deny, scope, remember, reason?}; ApprovalChoice and SiteAllowAnswer carry it
- [x] No group key: this session + 30 days is refused and the page gets a flag to disable it
- [x] Deny reason: strip control characters, clip at 300, append ' Reason from the user: "<text>"' to the refusal; no wire change

#### Testing Criteria
##### Contracts
- [x] ### Contracts
- [x] Each of the four combos stores the right record, and a second session sees exactly what its scope allows
- [x] Expired or tampered grants are refused
- [x] A remembered or shared PHI grant still refuses snapshot and screenshot
- [x] Deny with a reason returns the existing text plus the quoted reason; without a reason the text is unchanged
- [x] Old webmcpRemembered entries keep working

#### Acceptance Criteria
- [x] Given Allow (PHI) + all sessions + 30 days on site S, when a new agent session requests S, then no prompt opens and page-data verbs on S are refused
- [x] Given Deny with reason R, when the agent's verb returns, then its error ends with the quoted R

### Slice 2 — prompt-pages

#### Engineering
- [x] One plain-DOM builder prompt-page.ts using lib/features/dom.ts: header, details, option cards with radio dots, scrolling middle, pinned footer with Scope and Remember selects, Rule line, Confirm or Deny with matching ink shadow
- [x] Deny state: agent-error preview, reason textarea, quick-pick chips; duration controls hidden
- [x] Approve page: Args as a key/value block with Show all; no duration controls when the request offers none
- [x] Window sizes 480x600 (site allow, daemon-link.ts) and 460x560 (approval.ts)
- [x] Theme through existing style.css variables; prompt.css holds only what style.css lacks

#### Testing Criteria
##### Contracts
- [x] ### Contracts
- [x] Each page sends exactly the slice 1 answer shape
- [x] Deny hides the duration controls
- [x] A disabled combo cannot be sent
- [x] No button has focus on open
- [x] The gone state still shows for an answered or expired request

#### Acceptance Criteria
- [x] Given the site prompt, when the person picks Allow (PHI), All agent sessions and 30 days and clicks Confirm, then the background receives {choice phi, scope all, remember 30d}

### Slice 3 — revoke-docs-adr

#### Engineering
- [x] List remembered site grants (site, scope folder or all, PHI, expiry) with Revoke, reusing webMcpGrantRow
- [x] Docs for the four combos, PHI carry-over, the deny reason and revoke
- [x] ADR via /dg:adr amending 0045, 0046 and 0060

#### Testing Criteria
##### Contracts
- [x] ### Contracts
- [x] Revoking a remembered site grant removes it from storage, and the next request prompts again

#### Acceptance Criteria
- [x] Given a remembered site grant, when the person clicks Revoke in the panel, then it disappears and the agent's next request opens the prompt

## Slice Summaries
- (slice 1) grant-model: grant-store.ts (signed v2 store, v1 Web MCP entries still verify, shared session grants), site and Web MCP check order session, shared, group, all with PHI carry-over, new answer shape {choice, scope, remember, reason?}, groupAvailable and durations flags, deny reason suffix. Pages adapted minimally. 2778 bun tests pass, tsc clean.
- (slice 2) prompt-pages: prompt-page.ts is the one DOM builder (cards with radio rings, scrolling middle, pinned footer with Scope and Remember selects, rule line, matching Confirm and Deny); site-allow and approve pages rebuilt on it with prompt.css; deny state with agent-error preview, reason box and three chips; Args key/value block with Show all; window sizes 480x600 and 460x560; reason wired into values, unmask, password fill and trusted input deny texts. 2823 bun tests pass, tsc clean, build compiles.
- (slice 3) revoke-docs-adr: site grants show in the grants panel and popup (WebMcpGrantView kind site: scope, groupKey, phi, expiresAt) through webMcpGrantRow, each with Revoke; daemon-link revokes by scope and group key and Revoke all clears them; prompt.css moved to lib/features and the build ships only the hashed CSS; docs/pw.md and docs/webmcp.md describe the four combos, PHI carry-over, the deny reason and revoke; ADR 0065 amends 0045, 0046 and 0060. 2827 bun tests pass, tsc clean, build ok.

## Agent Notes
- (slice 1) ApprovalChoice.scope is optional (default session); requestSiteAllow and requestWebMcpApproval now return {answer, reason?}; SiteAllowAnswer is that object and SiteAllowOutcome is the old string union.
- (slice 1) Site grants use storage.local key siteRemembered and IndexedDB nonce db dg-site-grants (createIdbGrantNonces dbName arg); the webmcp wrapper revoke(grant) removes the tool grant at every scope, group included.
- (slice 1) Approve page remember checkbox maps to scope all + 30d (today's behavior); slice 2 replaces it with the four-combo controls and reads groupAvailable and durations from the request.
- (slice 1) Only the site refusal and the Web MCP deny text carry the deny reason; values, unmask, password fill and trusted input deny texts are unchanged.
- (slice 2) Ratified: this session plus 30 days with no group key allows this session only and stores nothing; the page shows that combo disabled and cannot send it.
- (slice 2) Ratified: the deny reason box shows on all approvals, so values, unmask, password fill and trusted input deny texts take the reason through denyReasonSuffix; those approvals still offer no Scope or Remember.
- (slice 2) Ratified: a phi answer on the approve page counts as deny.
- (slice 2) ApprovalRequest lost the remember label and gained denyText; SiteAllowRequest gained named. The page shows base deny text plus denyReasonSuffix; pw-ext builds the same base text.
- (slice 2) WXT emits entrypoints/prompt.css as an extra unlisted asset (assets/prompt.css) next to the hashed copy the pages load.
- (slice 3) WebMcpGrantView gained a site kind with no tool; daemon-link takes an optional rememberedSiteGrants option, and the test boot helper injects an in-memory one because bun has no indexedDB.
- (slice 3) prompt.css now lives at lib/features/prompt.css and imports the options style.css by relative path.
- (slice 3) plugins/dg/skills/pw/SKILL.md line 86 and references/real-browser.md line 84 still say "PHI checkbox"; they are outside this bundle's files.

## Issues Remediation

## Code Structure

grant-store.ts owns all remembered and shared grant logic; site-allow-prompt.ts and webmcp-approval.ts call it and keep no copies. prompt-page.ts is the only prompt page builder.

## Runbook

Runbook: none - no new operational procedure.
