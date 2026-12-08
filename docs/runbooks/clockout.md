---
title: Clockout weekly timesheet
purpose: Plan, apply, verify and submit a weekly Clockify timesheet with /dg:clockout and dg clockout.
owner: dg maintainers
last_verified: 2026-12-07
tags:
  - team:dg
  - component:clockout
  - type:cli
---

# Clockout weekly timesheet

- [What it does and who uses it](#what-it-does-and-who-uses-it)
- [Config and secrets](#config-and-secrets)
- [Deploy](#deploy)
- [Verify](#verify)
- [Operate](#operate)
- [What to do on errors](#what-to-do-on-errors)
- [Roll back](#roll-back)
- [FAQ](#faq)
- [Owners](#owners)

## What it does and who uses it

`/dg:clockout` builds a Monday-Friday timesheet from Outlook and GitHub evidence. It stops for approval. `dg clockout` then writes the entries to Clockify, verifies the week and, on request, submits it. Anyone who tracks time in Clockify and installs the dg plugin uses it.

The CLI refuses any week that is not exactly 8h per weekday and 40h in total, with existing entries counted. It creates entries and submits. It never edits or deletes an entry.

## Config and secrets

| Name | Kind | Lives in | Controls |
|---|---|---|---|
| `plugins.clockout.settings.api_key` | Credential reference | dg config, pointing at the dg credential store | The Clockify API key. Required by every subcommand except `week`. |
| `plugins.clockout.settings.workspace_id` | Setting | dg config | The workspace. Empty means the active workspace. |
| `plugins.clockout.settings.region` | Setting | dg config | A regional subdomain. Empty means `https://api.clockify.me`. |
| `plugins.clockout.settings.time_zone` | Setting | dg config | The IANA zone for the week, the 09:00 start and the entry dates. Empty means the system zone. |
| `plugins.clockout.settings.default_project` | Setting | dg config | A project that `inspect` always lists. |
| `plugins.clockout.settings.outlook_host` | Setting | dg config | The Outlook host. Falls back to `plugins.standup.settings.outlook_host`. |

Set up the credential. Never write the key in a file:

```sh
dg credentials set <credential-name>
dg config set plugins.clockout.settings.api_key --credential <credential-name>
```

See [Config](../config.md) for every key.

## Deploy

1. [ ] Install the dg plugin and CLI. See [Install](../install.md).
2. [ ] Create a Clockify API key in your Clockify profile settings.
3. [ ] Store it with `dg credentials set <credential-name>`.
4. [ ] Point the setting at it with `dg config set plugins.clockout.settings.api_key --credential <credential-name>`.
5. [ ] Set `time_zone` when the system zone is not your work zone: `dg config set plugins.clockout.settings.time_zone <zone>`.
6. [ ] Sign in to `gh` with `gh auth login`.
7. [ ] Load the browser extension if you want calendar evidence.

## Verify

1. Run `dg doctor clockout`. Expect no failed check. A missing `gh` is a warning.
2. Run `dg clockout week`. Expect `weekStart`, `weekEnd`, `dates` and `timeZone`. It needs no credential.
3. Run `dg clockout inspect`. Expect `relevantProjects` and `historyPatterns`. This proves the key and the workspace work.

## Operate

### Fill a week

1. Run `/dg:clockout` or `/dg:clockout --week YYYY-MM-DD`.
2. Read the plan table. Every day shows 8.0. The week shows 40.0.
3. Say "approve" to apply and verify. Say "approve and submit" to apply, verify and submit.
4. Say "submit" later to submit a week that is already verified.

### Check a week by hand

```sh
dg clockout verify --week YYYY-MM-DD
```

Expect `exact` to be `true`.

## What to do on errors

### `plugins.clockout.settings.api_key is not set. Next: run dg credentials set <name>, then dg config set plugins.clockout.settings.api_key --credential <name>.`

- Severity: Low
- Meaning: No key is configured.
- Check: `dg config get plugins.clockout.settings.api_key`.
- Fix: Run the two commands named in the message.

### `Credential <name> has no value. Next: run dg credentials set <name>.`

- Severity: Low
- Meaning: The setting points at a credential that holds no value.
- Check: `dg credentials list`.
- Fix: Run `dg credentials set <credential-name>` and enter the key.

### `Clockify <method> <path> failed with status <code>`

- Severity: Medium
- Meaning: Clockify refused or failed the call. Status 401 means a bad key. Status 429 means too many calls. A network error means no answer.
- Check: Run `dg clockout inspect`. Check the region and the workspace settings.
- Fix: Replace the key, correct `region` or `workspace_id`, or wait and run again.

### `No live project is named "<project>"`

- Severity: Low
- Meaning: The plan names a project that Clockify does not list. A task gives the same error with `task`.
- Check: `relevantProjects` in the `inspect` output.
- Fix: Plan again with a name from that list.

### `<N> live projects are named "<project>"; rename one in Clockify`

- Severity: Low
- Meaning: Two live projects share one name, so the CLI cannot pick one. A task gives the same error with `tasks`.
- Check: The project list in Clockify.
- Fix: Rename one project in Clockify, then plan again.

### `<Weekday> YYYY-MM-DD: existing <a>h, proposed <b>h, total <c>h. Every weekday must total exactly 8h.`

- Severity: Medium
- Meaning: The plan plus the existing entries do not total 8h for a day.
- Check: The `dailyTotals` in the `preview` output.
- Fix: Plan again so each day totals 8h. Live entries may have changed since the approval.

### `<Weekday> YYYY-MM-DD: the entries do not fit before local midnight`

- Severity: Low
- Meaning: Existing entries run late, so the new entries pass midnight.
- Check: The day's entries in `inspect`.
- Fix: Plan fewer minutes for that day, or fix the existing entries in Clockify.

### `An entry on the weekend YYYY-MM-DD falls inside the approval period` and `An entry that starts on YYYY-MM-DD crosses local midnight`

- Severity: Medium
- Meaning: The weekly approval period covers Monday to Sunday. Weekend time or a midnight-crossing entry would make the real total differ from the weekday totals.
- Check: The entries on that date in Clockify.
- Fix: Move or split the entry in Clockify, then run again.

### `A running timer that started on YYYY-MM-DD blocks this week. Stop it in Clockify first.`

- Severity: Medium
- Meaning: A timer is still running.
- Check: The Clockify timer.
- Fix: Stop the timer, then run again.

### `apply needs --confirm. Nothing was written.` and `submit needs --confirm. Nothing was written.`

- Severity: Low
- Meaning: The command ran without `--confirm`.
- Check: The command line.
- Fix: Add `--confirm` only after the user approved.

### `apply stopped after <n> of <total> entries: <reason>. Nothing was deleted.`

- Severity: High
- Meaning: A write failed midway. The CLI printed `created` and `remaining`.
- Check: `dg clockout verify --week YYYY-MM-DD`.
- Fix: Do not run `apply` again for the same plan. Plan the missing time as a new plan and get a new approval.

### `apply finished but the week is not exactly 8h per weekday. Run verify and review the week in Clockify.`

- Severity: High
- Meaning: The entries exist, but the totals are off.
- Check: `dg clockout verify --week YYYY-MM-DD`.
- Fix: Review the week in Clockify. Add or fix time by hand.

### `A <PENDING|APPROVED> approval request already exists for the week of YYYY-MM-DD. Nothing was submitted.`

- Severity: Low
- Meaning: The week is already submitted.
- Check: The approval status in Clockify.
- Fix: None. Do not submit again.

### `Clockify refused the submit with status <code>. The week may already be submitted, or the workspace approval period may not be weekly.`

- Severity: Medium
- Meaning: Clockify rejected the submit.
- Check: The workspace approval settings in Clockify.
- Fix: Set the approval period to weekly, or submit in Clockify.

## Roll back

1. Remove the entries in Clockify. The CLI never deletes entries.
2. Withdraw a submitted week in Clockify. The CLI cannot withdraw it.
3. Run `dg credentials delete <credential-name>` to remove the key.

## FAQ

### Setup

**Where does the key live?** In the dg credential store. The setting holds only the credential name.

**Which time zone does the CLI use?** The `--time-zone` option, then the plan's `timeZone`, then `time_zone`, then the system zone.

### Evidence

**Does the skill read the calendar without the extension?** No. It asks for the week's meetings in one line.

## Owners

dg maintainers. There is no on-call channel. Open an issue in the dg repository.
