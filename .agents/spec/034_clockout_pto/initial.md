# Clockout PTO support — Initial Notes

## Purpose
Add paid time off (PTO) verbs to `dg clockout` and to the /dg:clockout skill: read the balance, plan a request for a date range, create the requests after approval, and list them. The CLI does every Clockify read and write, prints JSON, and writes nothing without --confirm. The weekly verbs learn which days have a time off request or a holiday that Clockify fills in itself, so `apply` never adds entries that Clockify creates itself and `verify` reports `PTO requested, entries pending` or `Holiday, entries pending` instead of a gap. A per-run `--unrestricted` flag drops the 8h per weekday rule and the 40h per week rule for one run and keeps every other check. Every user-specific value comes from dg config or from live data, never from the repo.

## Scope
### Included
- `dg clockout pto balance`: balance, used, total and time unit for each policy assigned to the user, as JSON
- `dg clockout pto plan --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--policy <name>] [--note <text>]`: working days, dropped weekends, assigned holidays and days already requested, the runs, the hours and the balance afterward; it writes nothing
- `dg clockout pto request --plan <file> --confirm`: one request for each run of working days; prints id, status and balanceDiff for each; no write without --confirm
- `dg clockout pto list [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>]`: the user's time off requests in a window
- Five Clockify time off calls in the existing client, under the existing rules: key only in the X-Api-Key header, https only, redirects refused, errors built from the status and a path template only
- Host: the existing `plugins.clockout.settings.region` setting already builds `https://<subdomain>.clockify.me/api/v1`; a 401 from GET /user gains a hint that names the setting (see OPEN-1)
- Weekly verbs: inspect, preview, apply, verify and submit read the user's time off days and assigned holidays and follow one per-day rule for them
- Holidays in the weekly verbs: a holiday that Clockify fills in itself takes no plan entry, and its hours count in the day total and the week total (see OPEN-9)
- `--unrestricted` on preview, apply, verify and submit: it drops the exactly-8h-per-weekday rule and the 40h-per-week rule for that run; the --confirm gate and every other check stay (see OPEN-15)
- Skill text: a PTO section in SKILL.md, a new references/pto.md, and new keys and rules in references/workflow.md
- Docs: docs/runbooks/clockout.md, docs/config.md, docs/DEVELOPER.md and the two README rows
- Tests with the fake fetch only; no test makes a live call
- Skill token budget: raise `descriptions` with a Budget-Increase line in the build PR body (see Token Budget Impact)
### Excluded
- Half-day requests; `halfDay` is always false
- Canceling, withdrawing, editing or approving a time off request
- A request for another user
- A policy that counts in days (see OPEN-3)
- A special rule for a holiday that has no automatic entry; that day stays a normal day (see ASSUMED-18)
- A default workday other than 09:00 to 17:00 local and 8 hours, and a work week other than Monday to Friday; `--unrestricted` changes the totals rules for one run only
- A setting, an environment variable or a plan key that turns on `--unrestricted`
- A time entry on a weekend, with or without `--unrestricted` (see OPEN-16)
- A new host setting such as `api_host` (see OPEN-1)
- Reading the text of a Clockify error body
- Plain time entries on the PTO project for a time off day
- Any live Clockify call in a test
- Any real company, project, person, workspace, policy or host name, any time zone of the user, any email and any personal path in code, tests, samples, skill text or docs
