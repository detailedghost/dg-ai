# Clockout weekly timesheet skill — Initial Notes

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
