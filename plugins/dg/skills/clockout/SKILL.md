---
name: clockout
description: 'Plan, apply, verify and submit a weekly Clockify timesheet from Outlook and GitHub evidence: /dg:clockout [--week YYYY-MM-DD].'
allowed-tools: Bash(dg:*), Bash(gh search:*), Bash(gh api user:*)
---

# Skill: clockout

Build a Monday-Friday timesheet at exactly 8 hours per day and 40 hours per week. Show the plan, stop for approval, then write it with `dg clockout`. The CLI does every Clockify read and write. Nothing in this skill names a real company, project, task, site or person. Take those from config and from live CLI output.

First run: the block installs the CLI when it is missing. It prints an upgrade hint when the CLI is too old. Each Bash call works alone:

```bash
dg clockout --help >/dev/null 2>&1 ||
  "${DG_HOME:-$HOME/.local}/bin/dg" clockout --help >/dev/null 2>&1 ||
  { { dg --version >/dev/null 2>&1 || "${DG_HOME:-$HOME/.local}/bin/dg" --version >/dev/null 2>&1; } && echo "run dg upgrade"; } ||
  curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh -s -- --cli-only
```

Call `dg` in every later step. If `dg` alone does not answer, also after the bootstrap, call `${DG_HOME:-$HOME/.local}/bin/dg` instead. If the block prints "run dg upgrade", run `dg upgrade`, then run the step again.

If a step fails, run dg doctor clockout stash pw.

## Usage

**Usage:** `/dg:clockout [--week YYYY-MM-DD]`

## Flags

| Flag | Short | Effect | Default |
|---|---|---|---|
| `--week` | none | The Monday of the week to plan. | last completed Monday-Friday |

A week named in the conversation also counts. Read `references/workflow.md` for week selection and the plan file. Read `references/calendar.md` for Outlook evidence.

## Steps

1. Run `dg clockout week`. It prints the last completed Monday-Friday. Do not work out dates by hand. Pick the week as `references/workflow.md` says.
2. Run `dg clockout inspect --week <monday> --history-days 90`. It prints existing entries, live projects with tasks, and history patterns.
3. Gather evidence for Monday through Friday. Run the sources in parallel. Skip a source that fails and say which one.
   - Outlook calendar, in `references/calendar.md`.
   - GitHub, with `gh api user` for the login, then:
     - `gh search commits --author=<login> --author-date=<mon>..<fri>`
     - `gh search prs --author=@me --updated=<mon>..<fri>`, any state
     - `gh search prs --reviewed-by=@me --updated=<mon>..<fri>`
   - Drop issue activity.
4. Categorize with the rules in `references/workflow.md`. Evidence guides the category only. Never invent work that no evidence or history supports.
5. Show the plan as a table with the columns date, evidence summary, project and task, and hours. Show the exact Monday-Friday range. Every day totals 8.0 and the week totals 40.0, with existing time counted. Write nothing yet.
6. STOP. Ask for approval. Nothing reaches Clockify before the user approves.
7. Save the approved plan with `dg stash -u clockout .json`. Write the plan JSON to the path it prints. This file is the only file that `preview` and `apply` read.
8. Run `dg clockout preview --plan <file>`. Compare its entries and daily totals with the approved table. If they differ, stop and plan again from step 2. Never apply a plan the user did not approve.
9. Run `dg clockout apply --plan <file> --confirm`. Then run `dg clockout verify --week <monday>`. Report the hours per day.
10. Submit only when the user said to. Run `dg clockout verify --week <monday>`, then `dg clockout submit --week <monday> --confirm`. Report the week, the 40h total and the returned approval status.

## Hard gates

- Approval binds to the plan exactly as shown. Any edit to the plan shows the per-day totals again before the next step.
- Every weekday totals exactly 8h and the week totals exactly 40h, with existing entries counted.
- Keep unrelated existing entries. Never duplicate an entry.
- A CLI refusal is relayed to the user word for word. Do not retry it and do not work around it.
- `apply` and `submit` always carry `--confirm`, and only after the matching approval below.

## Approval

| User says | Do |
|---|---|
| "approve", "looks good" | Apply, then verify. Do not submit. |
| "approve and submit" | Apply, verify, then submit. |
| "submit", after a verified apply | Run verify again, then submit that week. |
| Approval with any condition, or unclear wording | Stop after verify, or before submit. Ask what the user means. |

## Privacy

- Never output attendee names, organizer names or the account name. Keep only the meeting subject and times.
- Keep company, client, project and task names out of this skill. Take them from live `dg clockout` output.
- Read the Outlook host with `dg config get plugins.clockout.settings.outlook_host`. When it is empty, read `plugins.standup.settings.outlook_host`. When both are empty, ask the user once for the host and offer to save it with `dg config set plugins.clockout.settings.outlook_host <host>`.
- Set up the Clockify key with `dg config set plugins.clockout.settings.api_key --credential <credential-name>`. Never print the key.

## On Failure

- A `dg clockout` error: show it to the user as printed. The runbook at `docs/runbooks/clockout.md` lists each one.
- `gh` not signed in: tell the user to run `gh auth login`, then skip GitHub.
- Calendar not reachable: use the fallback in `references/calendar.md`, or ask the user for the meetings in one line.
