---
feature: "Clockout weekly timesheet skill"
feature_snake_case: clockout_timesheet
date: "2026-12-07"
version: "1.0"
status: draft
current_slice: 0
pr_strategy: single
slices:
  - id: 1
    name: "zoned-week-helpers"
    depends_on: []
    files: ["pkg/common/src/zoned-date.ts", "pkg/common/src/index.ts", "pkg/common/__tests__/zoned-date.spec.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: low
      qa: [dg:qa-code]
  - id: 2
    name: "dg-clockout-cli"
    depends_on: [1]
    files: ["pkg/skills-cli/src/clockout/**", "pkg/skills-cli/src/commands/clockout.ts", "pkg/skills-cli/src/register-all.ts", "pkg/skills-cli/src/doctor/registry.ts", "pkg/skills-cli/src/completion/tree.json", "pkg/skills-cli/__tests__/clockout-*.spec.ts", "pkg/skills-cli/__tests__/lazy-commands.spec.ts", "pkg/skills-cli/__tests__/completion.spec.ts", "pkg/skills-test/__tests__/cli-smoke.spec.ts", "docs/config.md", "docs/DEVELOPER.md"]
    agents:
      primary: dg:js
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:security]
  - id: 3
    name: "clockout-skill"
    depends_on: [2]
    files: ["plugins/dg/skills/clockout/**", "plugins/dg/skills/README.md", "README.md", "docs/install.md", "docs/runbooks/clockout.md", "docs/runbooks/INDEX.md", "pkg/common/__tests__/installed-skill-files.ts", "pkg/skills-test/__tests__/skill-index-docs.spec.ts", "pkg/skills-test/__tests__/clockout-skill.spec.ts", "scripts/skill-token-budgets.json"]
    agents:
      primary: dg:lore
      confidence: high
      complexity: medium
      qa: [dg:qa-writer]
execution:
  profile: balance
---

# Clockout weekly timesheet skill

## Purpose
Add /dg:clockout, a skill that builds, reviews, applies, verifies and optionally submits a weekly Clockify timesheet from Outlook calendar and GitHub activity. A new `dg clockout` CLI command does every Clockify read and write, with guards that refuse any week that is not exactly 8h per weekday and 40h in total, existing time counted. The skill keeps an approval-before-write gate: 'approve' applies, and only 'approve and submit' submits. Every user-specific value (API key, workspace, time zone, default project, Outlook host) comes from plugins.clockout.settings or from live data, never from the repo.

## Scope
### Included
- Shared zoned-date helpers in @dg/common: add days, Monday-Friday week for a Monday, last completed workweek, date in a time zone, zoned date-time to UTC
- `dg clockout` with subcommands week, inspect, preview, apply, verify and submit, all JSON on stdout
- Clockify REST client inside pkg/skills-cli/src/clockout with injectable fetch for tests
- Config: plugins.clockout.settings.api_key (credential reference, required), workspace_id (optional, default the user's active workspace), region (optional regional subdomain), time_zone (optional, default the system time zone), default_project (optional, no default), outlook_host (optional, falls back to plugins.standup.settings.outlook_host)
- Guards: apply and submit need --confirm; exact 8h per weekday and 40h per week including existing entries; refuse running entries; refuse a submit when a pending approval exists for that week; resolve project and task names to live ids, never hardcoded ids
- Skill files plugins/dg/skills/clockout: SKILL.md, references/workflow.md, references/calendar.md, agents/openai.yaml, all neutral (no company, client, workspace, project, task, path, time zone or email)
- Evidence: Outlook through `dg pw --ext tools` and `dg pw --ext call dg_outlook_calendar_list`, with the standup work-week view fallback; GitHub through `gh search commits` and `gh search prs` as in /dg:standup
- Doctor checks, completion tree, CLI smoke, installed-skill-files, skill indexes, README rows, docs/config.md keys, docs/DEVELOPER.md entry, docs/install.md row, skill token budget bump
- Runbook: new docs/runbooks/clockout.md — new plugin settings and a new stored credential
### Excluded
- Any edit to branch feature/outlook_calendar or its worktree
- A hard code dependency on the Outlook calendar WebMCP tools; the skill detects them at run time
- Reading a .env file or any personal path; the CLI reads only dg config and the dg credential store
- A durable named pw browser profile or session; the extension uses the signed-in browser
- Hardcoded categorization tables, project names or task names; categorization comes from default_project, live task names and up to 90 days of history
- Refactoring the standup date helpers onto the new shared module
- Editing or deleting existing Clockify entries; the CLI only creates entries and submits
- Configurable hour targets; 8h per weekday and 40h per week stay fixed

### Slice 1 — zoned-week-helpers

#### Engineering
- [ ] Add pkg/common/src/zoned-date.ts exporting addDays, weekForMonday, lastCompletedWorkweek, dateInTimeZone, zonedDateTimeToUtc and the WeekRange type
- [ ] Parse dates strictly as YYYY-MM-DD and reject days that do not exist
- [ ] Take the time zone as a required argument; no module default zone
- [ ] Export the module from pkg/common/src/index.ts
- [ ] Fix signatures: addDays(date, days), weekForMonday(monday), lastCompletedWorkweek(today: YYYY-MM-DD string), dateInTimeZone(instant, timeZone), zonedDateTimeToUtc(date, time, timeZone); WeekRange is { weekStart, weekEnd, dates }
- [ ] DST rule: a local time in a spring-forward gap shifts forward; a repeated fall-back time takes the earlier instant
- [ ] Reject an unknown time zone and a bad HH:MM[:SS] time with one clear error that names the argument
- [ ] Use only Intl.DateTimeFormat and Date.UTC math, no host-zone getters; no side effects or node-only imports in the module

#### Testing Criteria
##### Contracts
- [ ] Contract: weekForMonday(d) returns weekStart d, weekEnd d+4 and five dates, and throws for a non-Monday
- [ ] Contract: lastCompletedWorkweek(today) returns the previous week on Monday-Friday and the week that just ended on Saturday and Sunday
- [ ] zonedDateTimeToUtc round-trips through dateInTimeZone across a DST change in a zone with DST and in UTC
- [ ] Invalid dates such as 2026-02-30 throw
- [ ] Boundary tests: Monday, Friday, Saturday and Sunday as today; a week across a month end, a year end and a leap day
- [ ] DST gap and overlap tests follow the stated rule; unknown zone and bad time strings throw the clear error
- [ ] One test runs with a non-UTC TZ on the host and gets the same results

#### Acceptance Criteria
- [ ] Given a Wednesday, when lastCompletedWorkweek runs, then it returns the Monday-Friday of the previous calendar week
- [ ] Given a Saturday, when lastCompletedWorkweek runs, then it returns the Monday-Friday that just ended
- [ ] bun test in pkg/common passes and tsc --noEmit is clean

### Slice 2 — dg-clockout-cli

#### Engineering
- [ ] Register `dg clockout` lazily in commands/clockout.ts; the command file imports only the lazy-command allowlist
- [ ] Subcommands: week [--today], inspect [--week] [--history-days 0-93], preview --plan FILE, apply --plan FILE --confirm, verify --week, submit --week --confirm; global --time-zone override
- [ ] Config resolution in clockout/config.ts: read plugins.clockout.settings; resolve api_key through the credential store client get, as pkg/inbox/src/config/load.ts does; workspace_id empty means the active workspace from GET /user; region empty means api.clockify.me; time_zone empty means the system time zone
- [ ] On a missing api_key, fail with the next step: dg credentials set <name>, then dg config set plugins.clockout.settings.api_key --credential <name>; never print the key
- [ ] Clockify client in clockout/client.ts with injectable fetch; plan validation, daily-total checks and pending-approval check in clockout/plan.ts; command flow in clockout/index.ts
- [ ] inspect lists projects seen in history plus default_project when set, with their active tasks; no hardcoded project names
- [ ] preview and apply resolve project and task names case-insensitively to one live id and fail on zero or many matches; entries start at 09:00 local or after the last existing entry that day and must not cross midnight
- [ ] apply verifies after it writes; submit verifies exact 8h days first and refuses when a pending approval for the same week exists
- [ ] Doctor: skillFilesCheck(['clockout']), optional gh toolCheck, allowRuleCheck('clockout'); register in doctor/registry.ts
- [ ] Regenerate completion/tree.json with scripts/completion-trees.ts
- [ ] Document the six settings keys and the credential setup in docs/config.md; add the command to docs/DEVELOPER.md
- [ ] The client sends the key only in the X-Api-Key header, sets redirect: "error", uses https only, and builds errors from status and endpoint path only
- [ ] region must match ^[a-z0-9]+(-[a-z0-9]+)*$ and forms https://<region>.clockify.me; any other value fails before a request
- [ ] GETs have a timeout and a bounded retry; POSTs never retry
- [ ] Time-entry reads page until a short page; inspect history covers history-days before the week plus the target week
- [ ] Existing entries are bucketed by their start date in the effective time zone; a running entry (null end) is refused by date, never by description
- [ ] apply re-runs the full preview guard on live data right before it writes; on a POST failure midway it prints created for what landed and the remaining entries, and exits non-zero; it never deletes
- [ ] submit re-reads entries, refuses a pending or approved request for the same user and week start, sends the computed Monday with period WEEKLY, and reports a 4xx clearly; confirm the request body against the Clockify API docs during build
- [ ] No project, task or workspace id appears in any stdout
- [ ] Register clockout after standup; regenerate tree.json with scripts/completion-trees.ts and run its --check; update order-sensitive completion.spec expectations on purpose
- [ ] The doctor registry entry lands in this slice, because doctor-coverage.spec.ts requires doctor checks and an allow-rule check for every registered command; run that spec in this slice's verify step

#### Testing Criteria
##### Contracts
- [ ] Contract: plan JSON is { weekStart, timeZone?, entries: [{ date, project, task?, description?, minutes }] } and validation rejects dates outside the week, empty projects and non-positive or non-integer minutes
- [ ] Contract: preview, apply, verify and submit print JSON with dailyTotals or days per date and never print the API key or ids of projects and tasks in preview
- [ ] Daily-total check fails with existing, proposed and total in the message when any weekday is not exactly 8h
- [ ] apply and submit without --confirm exit non-zero and make no POST, asserted with a fake fetch
- [ ] submit refuses when the week is not exact and when a PENDING approval exists for the same user and week start
- [ ] Config: empty workspace_id calls GET /user and uses its active workspace; region builds the regional base URL; a missing credential fails with the next-step message
- [ ] Name resolution fails on zero and on two matches
- [ ] lazy-commands, completion and cli-smoke specs list clockout
- [ ] A failing fake fetch (401, 500) gives an error that does not contain the key
- [ ] region values with a dot, slash, @ or port are refused with no request made
- [ ] A POST that fails once is not retried; a two-page time-entry fake is read in full
- [ ] A DST-change week and a non-UTC zone bucket existing entries on the right days
- [ ] A partial apply prints created and remaining entries and exits non-zero
- [ ] dg config set plugins.clockout.settings.api_key <plaintext> is refused

#### Acceptance Criteria
- [ ] Given no settings, when `dg clockout week` runs, then it prints the last completed Monday-Friday in the system time zone without needing a credential
- [ ] Given a plan that leaves Tuesday at 7.5h, when preview runs, then it exits non-zero and names Tuesday
- [ ] Given a valid plan, when apply runs without --confirm, then nothing is written
- [ ] Given an exact week with a pending approval, when submit --confirm runs, then it refuses
- [ ] bun test for pkg/skills-cli and pkg/skills-test passes and tsc --noEmit is clean

### Slice 3 — clockout-skill

#### Engineering
- [ ] SKILL.md in the shape of standup: frontmatter with a one-line description and narrow allowed-tools, the CLI bootstrap block, usage, flags (--week YYYY-MM-DD), steps, hard gates, privacy, on-failure
- [ ] Steps: dg clockout week, then inspect --history-days 90; gather Outlook and GitHub evidence; present a dated plan at exactly 8h per weekday and 40h total with existing time counted; stop for approval; stash the approved plan with dg stash -u clockout .json; preview and compare; apply --confirm; verify; submit --confirm only when the user said submit
- [ ] Approval semantics: approve or looks good applies and verifies, no submit; approve and submit does both; submit after a verified apply submits that week; ambiguous wording stops after verify and asks
- [ ] references/workflow.md: week selection, the plan contract, neutral categorization rules (prefer default_project when set, then the most-used project and task in history whose live task name fits the evidence: meetings, support, pipelines, research and one-to-ones), keep descriptions empty unless history uses them
- [ ] references/calendar.md: call dg_outlook_calendar_list once for the Monday-Friday range when dg pw --ext tools lists it, else follow the standup work-week view fallback; keep titles only, never attendee, organizer or account names
- [ ] Outlook host from plugins.clockout.settings.outlook_host, else plugins.standup.settings.outlook_host, else ask once and offer to save
- [ ] agents/openai.yaml with neutral display name, short description and default prompt
- [ ] Register the skill files in installed-skill-files.ts and the skill indexes; add README, plugins README and docs/install.md rows
- [ ] Write docs/runbooks/clockout.md with /dg:runbook covering the credential and settings setup, and update INDEX.md
- [ ] Raise the descriptions budget in scripts/skill-token-budgets.json and record a Budget-Increase line for the PR body
- [ ] Write every skill file fresh from this plan; use placeholders such as <credential-name>, <project> and <host> in all examples
- [ ] allowed-tools: Bash(dg:*), Bash(gh search:*), Bash(gh api user:*); no Jira tools
- [ ] Approval rules: approval binds to the plan exactly as shown, and any edit re-shows per-day totals first; the stashed plan file is the only file preview and apply read; a later bare submit re-runs verify first; approve with any condition is ambiguous and stops before submit; a CLI refusal is relayed, not retried
- [ ] calendar.md: run dg pw --ext tools, read the schema, build start and end from the week output, pass an explicit limit and call again or warn when the result count equals it; pass calendar only when the schema has it; tell the user when the fallback runs
- [ ] Keep a short, self-contained fallback that says it uses the same method as /dg:standup, with the same privacy rules
- [ ] Index rows use the backtick form the index spec matches; docs/install.md row names the Clockify credential, gh and the extension
- [ ] List all four shipped files in installed-skill-files.ts so skill-files.spec.ts passes
- [ ] Set the descriptions budget to the measured total and record the Budget-Increase line
- [ ] Runbook front matter: owner dg maintainers, no on-call channel, neutral tags, no urlSink; quote slice 2's final error messages
- [ ] SKILL.md carries the doctor line `If a step fails, run dg doctor clockout stash pw.` that doctor-coverage.spec.ts requires of a skill that calls the CLI
- [ ] Week selection: a week named in the conversation wins; otherwise the last completed Monday-Friday from `dg clockout week`; if that week is already exact or submitted, say so, show the dates of the week before and plan that one, never switch silently
- [ ] Evidence guides categorization only; never invent work that no evidence or history supports
- [ ] If live totals change between approval and apply (preview differs from the approved table), stop and plan again; never duplicate an entry and keep unrelated existing entries
- [ ] Plan table columns: date, evidence summary, project and task, hours; show the exact Monday-Friday range, each day at 8.0 and the week at 40.0
- [ ] After submit, report the week, the 40h total and the returned approval status
- [ ] Calendar evidence keeps each event's subject, start, end, all-day flag and the user's own response; drop organizer, attendees, location and the account name; the fallback keeps the time range from each label
- [ ] GitHub evidence for the week: `gh search commits --author=<login> --author-date=<mon>..<fri>`, `gh search prs --author=@me --updated=<mon>..<fri>` in any state, and `gh search prs --reviewed-by=@me --updated=<mon>..<fri>`; issue activity is dropped

#### Testing Criteria
##### Contracts
- [ ] Contract: SKILL.md names every dg clockout subcommand that slice 2 ships and no other
- [ ] clockout-skill.spec.ts asserts the approval gate text, the approve versus approve-and-submit rule and the 8h and 40h rule are present
- [ ] clockout-skill.spec.ts asserts the skill files hold no absolute home path, no IANA zone literal and no email address
- [ ] skill-index-docs and installed-skill-files list clockout; scripts/skill-tokens.ts --gate passes
- [ ] Read the subcommand list from completion/tree.json instead of a hardcoded array
- [ ] workflow.md names the plan shape and the output keys from Code Structure
- [ ] The skill files hold no Area/City time zone literal, no home path and no email address
- [ ] Approval wording tests cover approve, approve and submit, a later submit and the ambiguous case

#### Acceptance Criteria
- [ ] Given the plugin is installed, when the user runs /dg:clockout, then the skill shows a plan and writes nothing before approval
- [ ] Given the user says approve, then entries are applied and verified and the week is not submitted
- [ ] Given the calendar tools are missing, then the skill uses the work-week view fallback and says so
- [ ] pkg/skills-test passes and the skill token gate passes

## Slice Summaries

## Agent Notes

## Issues Remediation

## Code Structure

### Zoned week helpers
- **Decision:** Time-zone-aware week and date helpers live in `@dg/common` and take the time zone as an argument; the clockout CLI imports them.
- **Home:** `pkg/common/src/zoned-date.ts`
- **Rationale:** The shared-utilities rule puts date-time helpers in the shared module; standup already keeps its own date code, so clockout is the second caller.
- **Alternatives:** Local helpers in `pkg/skills-cli/src/clockout/` — breaks the shared-utilities rule; refactor standup onto them now — out of scope.
- **Applies to:** slices 1, 2

### Clockout plan JSON and CLI output
- **Decision:** The plan file is `{ weekStart, timeZone?, entries: [{ date, project, task?, description?, minutes }] }` with names, never ids. `inspect` prints `week`, `timeZone`, `dailyTotals`, `entries`, `relevantProjects` and `historyPatterns`; `preview` prints `dailyTotals` (existing, proposed, total) and entries with start and end; `verify` prints `days`, `totalHours` and `exact`; `apply` prints `created` and `verification`; `submit` prints `submitted`, `week` and `approval`.
- **Home:** `pkg/skills-cli/src/clockout/plan.ts` (types), `plugins/dg/skills/clockout/references/workflow.md` (the documented contract)
- **Rationale:** The skill writes the plan and reads every output, so the shape is the one contract between slices 2 and 3.
- **Alternatives:** Ids in the plan — the agent would have to copy opaque ids and could pick a stale one; free-text CLI output — the agent would parse prose.
- **Applies to:** slices 2, 3

### Clockout settings and the credential
- **Decision:** Settings live under `plugins.clockout.settings`: `api_key` (credential reference), `workspace_id`, `region`, `time_zone`, `default_project`, `outlook_host`. The CLI reads the first five; the skill reads `default_project` through inspect output and `outlook_host` through `dg config get`.
- **Home:** `pkg/skills-cli/src/clockout/config.ts`, `docs/config.md`, `plugins/dg/skills/clockout/SKILL.md`
- **Rationale:** dg config already forces a key ending in `api_key` to be a credential reference, so the key never sits in a file, and the names stay out of the public repo.
- **Alternatives:** An env file path setting — keeps a plaintext secret on disk; env var only — no dg doctor or config story.
- **Applies to:** slices 2, 3
