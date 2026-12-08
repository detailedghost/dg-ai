# Clockout workflow

## Week selection

1. A week named in the conversation wins. Turn it into its Monday. Run `dg clockout inspect --week <monday>` to read it.
2. Otherwise run `dg clockout week`. Use its `weekStart` as the Monday.
3. Run `dg clockout inspect --week <monday> --history-days 90`. Then run `dg clockout verify --week <monday>`. If it prints `exact: true`, the hours are complete: add no entries. Then run `dg clockout submit` only when the user asks to submit it. If the user says the week was submitted, the week is done. The rounded `dailyTotals` in `inspect` are not proof. Say so. Show the dates of the week before. Plan that week. Never switch weeks silently.
4. Put the time zone before the subcommand when the user names one: `dg clockout --time-zone <zone> week`. Without it, the CLI uses `plugins.clockout.settings.time_zone`, then the system zone.

`dg clockout week` prints `weekStart`, `weekEnd`, `dates` and `timeZone`.

## Plan contract

The plan file holds names, never ids:

```json
{
  "weekStart": "YYYY-MM-DD",
  "timeZone": "<zone>",
  "entries": [
    { "date": "YYYY-MM-DD", "project": "<project>", "task": "<task>", "description": "", "minutes": 120 }
  ]
}
```

- `weekStart` is the Monday. Each `date` is a day from Monday to Friday.
- `timeZone`, `task` and `description` are optional. `minutes` is a positive whole number.
- Every weekday must total 480 minutes, existing entries included. The week must total 2400.
- Copy `project` and `task` from `relevantProjects` in the `inspect` output. The CLI matches live names and refuses an unknown one.
- Write the file only to the path from `dg stash -u clockout .json`.

## CLI output keys

| Command | Keys |
|---|---|
| `week` | `weekStart`, `weekEnd`, `dates`, `timeZone` |
| `inspect` | `week`, `timeZone`, `dailyTotals`, `entries`, `relevantProjects`, `historyPatterns` |
| `preview` | `dailyTotals` (`existing`, `proposed`, `total`), `entries` with `start` and `end` |
| `verify` | `days`, `totalHours`, `exact` |
| `apply` | `created`, `verification` |
| `submit` | `submitted`, `week`, `approval` |

`relevantProjects` lists each project with its `tasks` and an `isDefault` flag. `historyPatterns` lists the most-used `project` and `task` pairs with `entries`, `hours` and `descriptions`.

## Categorization

Evidence guides the category. History and live task names decide it. Never invent work.

1. Prefer the project marked `isDefault`, when one is set.
2. Otherwise take the most-used project and task in `historyPatterns` whose live task name fits the evidence.
3. Match by kind of work: meetings, support, pipelines, research and one-to-ones. Match on the live task name, not on a guess.
4. Fill each day to 8.0 hours. Count existing entries first. Fill only the gap.
5. Keep `description` empty unless `historyPatterns` shows the user writes descriptions for that task. Then write one in the same style.
6. When no project or task fits a block of time, ask the user. Do not guess.

## Present and apply

- Show one table: date, evidence summary, project and task, hours. State the Monday-Friday range. Each day shows 8.0. Show 40.0 for the week.
- Any edit to the plan shows the per-day totals again before the next step.
- After `preview`, compare its entries and `dailyTotals` with the approved table. If they differ, stop and plan again.
- A refusal from the CLI is relayed to the user, not retried. A failed `apply` prints `created` and `remaining`. Report both. Do not run `apply` again for the same entries.
