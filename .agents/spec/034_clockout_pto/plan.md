---
feature: "Clockout PTO support"
feature_snake_case: clockout_pto
date: "2026-12-15"
version: "1.0"
status: draft
current_slice: 0
pr_strategy: single
slices:
  - id: 1
    name: "pto-read-verbs"
    depends_on: []
    files: ["pkg/common/src/zoned-date.ts", "pkg/common/__tests__/zoned-date.spec.ts", "pkg/skills-cli/src/clockout/**", "pkg/skills-cli/src/commands/clockout.ts", "pkg/skills-cli/src/completion/tree.json", "pkg/skills-cli/__tests__/clockout-*.spec.ts", "pkg/skills-cli/__tests__/clockout-fixtures.ts", "pkg/skills-cli/__tests__/completion.spec.ts", "plugins/dg/skills/clockout/SKILL.md"]
    agents:
      primary: dg:js
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:security]
  - id: 2
    name: "pto-request"
    depends_on: [1]
    files: ["pkg/skills-cli/src/clockout/**", "pkg/skills-cli/src/commands/clockout.ts", "pkg/skills-cli/src/completion/tree.json", "pkg/skills-cli/__tests__/clockout-*.spec.ts", "pkg/skills-cli/__tests__/clockout-fixtures.ts", "pkg/skills-cli/__tests__/completion.spec.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:security]
  - id: 3
    name: "pto-aware-week"
    depends_on: [2]
    files: ["pkg/skills-cli/src/clockout/**", "pkg/skills-cli/__tests__/clockout-*.spec.ts", "pkg/skills-cli/__tests__/clockout-fixtures.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: high
      qa: [dg:qa-code]
  - id: 4
    name: "pto-skill-docs"
    depends_on: [3]
    files: ["plugins/dg/skills/clockout/**", "plugins/dg/skills/README.md", "README.md", "docs/runbooks/clockout.md", "docs/runbooks/INDEX.md", "docs/config.md", "docs/DEVELOPER.md", "pkg/common/__tests__/installed-skill-files.ts", "pkg/skills-test/__tests__/clockout-skill.spec.ts", "scripts/skill-token-budgets.json"]
    agents:
      primary: dg:lore
      confidence: high
      complexity: medium
      qa: [dg:qa-writer]
execution:
  profile: balance
---

# Clockout PTO support

## Purpose
Add paid time off (PTO) verbs to `dg clockout` and to the /dg:clockout skill: read the balance, plan a request for a date range, create the requests after approval, and list them. The CLI does every Clockify read and write, prints JSON, and writes nothing without --confirm. The weekly verbs learn which days have a time off request, so `apply` never adds entries that Clockify creates itself and `verify` reports `PTO requested, entries pending` instead of a gap. Every user-specific value comes from dg config or from live data, never from the repo.

## Scope
### Included
- `dg clockout pto balance`: balance, used, total and time unit for each policy assigned to the user, as JSON
- `dg clockout pto plan --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--policy <name>] [--note <text>]`: working days, dropped weekends, assigned holidays and days already requested, the runs, the hours and the balance afterward; it writes nothing
- `dg clockout pto request --plan <file> --confirm`: one request for each run of working days; prints id, status and balanceDiff for each; no write without --confirm
- `dg clockout pto list [--from <YYYY-MM-DD>] [--to <YYYY-MM-DD>]`: the user's time off requests in a window
- Five Clockify time off calls in the existing client, under the existing rules: key only in the X-Api-Key header, https only, redirects refused, errors built from the status and a path template only
- Host: the existing `plugins.clockout.settings.region` setting already builds `https://<subdomain>.clockify.me/api/v1`; a 401 from GET /user gains a hint that names the setting (see OPEN-1)
- Weekly verbs: inspect, preview, apply, verify and submit read the user's time off days and follow one per-day rule for them
- Skill text: a PTO section in SKILL.md, a new references/pto.md, and new keys and rules in references/workflow.md
- Docs: docs/runbooks/clockout.md, docs/config.md, docs/DEVELOPER.md and the two README rows
- Tests with the fake fetch only; no test makes a live call
- Skill token budget: raise `descriptions` with a Budget-Increase line in the build PR body (see Token Budget Impact)
### Excluded
- Half-day requests; `halfDay` is always false
- Canceling, withdrawing, editing or approving a time off request
- A request for another user
- A policy that counts in days (see OPEN-3)
- Holiday awareness in inspect, preview, apply, verify and submit (see OPEN-9); only `pto plan` reads holidays
- A workday other than 09:00 to 17:00 local and 8 hours, and a work week other than Monday to Friday
- A new host setting such as `api_host` (see OPEN-1)
- Reading the text of a Clockify error body
- Plain time entries on the PTO project for a time off day
- Any live Clockify call in a test
- Any real company, project, person, workspace, policy or host name, any time zone of the user, any email and any personal path in code, tests, samples, skill text or docs

### Slice 1 — pto-read-verbs

#### Engineering
- [ ] Before any code, read `## Code Structure`, `## API Facts`, `## Open Decisions`, `## Assumptions`, `## Test Plan` and `## Privacy Rules` in this plan
- [ ] Move `Session`, `connect` and `isoSeconds` from pkg/skills-cli/src/clockout/index.ts to a new pkg/skills-cli/src/clockout/session.ts; index.ts imports them; no behavior changes
- [ ] In `connect`, catch a ClockifyError with status 401 from `getUser` and throw a DgCliError with this text: `Clockify GET /user failed with status 401. The key is wrong, or the workspace is on another host. A workspace on a regional or corporate subdomain needs that subdomain in plugins.clockout.settings.region.`
- [ ] Add `eachDate(from, to)` to pkg/common/src/zoned-date.ts: it returns every YYYY-MM-DD from `from` to `to`, both included, and throws when `to` is before `from`
- [ ] Add `isWeekend(date)` to pkg/common/src/zoned-date.ts: true for Saturday and Sunday; it uses the strict date parse the module already has
- [ ] Add client method `getTimeOffBalance(workspace, user)`: GET /workspaces/:id/time-off/balance/user/:id
- [ ] Add client method `listTimeOffPolicies(workspace)`: GET /workspaces/:id/time-off/policies with `status=ACTIVE`, read page by page like the other list calls (see ASSUMED-9)
- [ ] Add client method `listHolidays(workspace, user, range)`: GET /workspaces/:id/holidays/in-period with `assigned-to`, `start` and `end`; `start` and `end` are UTC instants that end in Z
- [ ] Add client method `listTimeOffRequests(workspace, body)`: POST /workspaces/:id/time-off/requests with `start`, `end`, `users: [<user id>]`, `statuses: ["ALL"]`, `page` from 1 and `pageSize: 200`; read pages until a short page, at most 100 pages
- [ ] Each new client method checks the body shape and throws `Clockify <METHOD> <template> returned an unexpected body` on a mismatch, as `getUser` does; a `requests` value of null reads as an empty list
- [ ] The time off list POST is a read, but it follows the POST rule: no retry
- [ ] Add pkg/skills-cli/src/clockout/pto-plan.ts for pure logic: types, policy pick, day classes, runs, request windows and balance math
- [ ] Add pkg/skills-cli/src/clockout/pto.ts for the command flow: `runPto(sub, options, deps)` prints JSON through the same `write` seam and the same `ClockoutDeps` as `runClockout`
- [ ] Policy pick: the candidates are the ACTIVE policies that have an entry in the user's `balances[]` (join key in ASSUMED-3). One candidate is used. Several need `--policy <name>`, matched case-insensitively with the `findOne` rules. Never pick a policy by a name in code (see OPEN-2)
- [ ] Policy pick errors: `No time off policy has a balance for this user.`, `<N> time off policies have a balance. Name one with --policy.` and `No time off policy with a balance is named "<name>"`
- [ ] Refuse a policy whose `timeUnit` is not HOURS: `Time off policy "<name>" counts in <unit>. Only HOURS is supported.` (see OPEN-3)
- [ ] Day classes for each date from --from to --to in the effective time zone: `weekend`; `holiday` when the date is inside an assigned holiday's `datePeriod`, both ends included; `requested` when the user's own PENDING or APPROVED request covers it (see OPEN-4); else `work`
- [ ] A request covers the local dates from its period start through its period end minus 1 ms, in the effective time zone (see ASSUMED-6)
- [ ] A holiday date that is not a plain YYYY-MM-DD value fails as an unexpected body; never guess a day (see ASSUMED-5)
- [ ] Runs: each longest run of back-to-back calendar dates whose class is `work`; each day in a run costs 8 hours
- [ ] Request window for a run: start is the first date at 09:00 local and end is the last date at 17:00 local, each converted with `zonedDateTimeToUtc` and printed with `isoSeconds`; export `START_OF_DAY` from plan.ts and add `END_OF_DAY = "17:00"` beside it
- [ ] `pto balance` prints `{ balances: [{ policy, balance, used, total, timeUnit }] }`, one item for each entry in the balance call
- [ ] `pto plan` prints `{ from, to, timeZone, policy, timeUnit, requiresApproval, note, days: [{ date, kind, name? }], runs: [{ start, end, days, hours, startUtc, endUtc }], totalHours, balance: { before, cost, after, sufficient } }`; `name` is the holiday name from live data
- [ ] `balance.sufficient` is true when `after` is zero or more, or when the policy has `allowNegativeBalance: true` (see OPEN-6); `pto plan` prints an insufficient plan and exits zero
- [ ] `requiresApproval` is the policy's `approve.requiresApproval` when it is a boolean, else null
- [ ] `pto plan` fails with `--to must not be before --from` and with `No working day from <from> to <to>. Weekends, holidays and days with a time off request are dropped.`
- [ ] `pto list` prints `{ from, to, timeZone, requests: [{ id, policy, start, end, status, balanceDiff, note }] }` sorted by start; `start` and `end` are local dates; without flags the window runs from 30 days before today to 365 days after today (see OPEN-12)
- [ ] A 403 or 404 from a time off call in a pto verb throws `Time off is not available in this workspace or for this API key.` (see OPEN-10)
- [ ] Register the group `pto` under `clockout` in pkg/skills-cli/src/commands/clockout.ts with `balance`, `plan` and `list`; each action lazy-imports ../clockout/pto and passes the parent's `--time-zone`
- [ ] Regenerate pkg/skills-cli/src/completion/tree.json with `bun scripts/completion-trees.ts` and run its `--check`; `pto` is the first two-level group in this tree
- [ ] Add one sentence to plugins/dg/skills/clockout/SKILL.md that names `dg clockout pto`, so clockout-skill.spec.ts still passes; slice 4 writes the full text
- [ ] Extend the fake backend in clockout-fixtures.ts with balances, policies, holidays, time off requests and a failure status for each time off path; route the time off list POST before the entry-create branch
- [ ] `posted()` in clockout-fixtures.ts returns write calls only; it leaves out the time off list POST and nothing else
- [ ] stdout of every pto verb holds no API key, no workspace id, no user id and no policy id; a request id is printed because the user needs it

#### Testing Criteria
##### Contracts
- [ ] Contract: `pto balance` prints `{ balances: [{ policy, balance, used, total, timeUnit }] }` for a fake with two policies and makes only GET /user and the balance GET
- [ ] Contract: `pto plan` prints the keys `from`, `to`, `timeZone`, `policy`, `timeUnit`, `requiresApproval`, `note`, `days`, `runs`, `totalHours` and `balance`, and its only POST is the time off list read
- [ ] Contract: `pto list` posts a body with `start`, `end`, `users` holding the user id, `statuses` equal to ["ALL"], `page` and `pageSize` 200, and prints `{ from, to, timeZone, requests }`
- [ ] Contract: an error from each new call reads `Clockify <METHOD> <template> failed with status <code>` with no id, no body text and no key
- [ ] Thursday to the next Tuesday with no holiday gives two runs: Thursday-Friday with 2 days and 16 hours, and Monday-Tuesday with 2 days and 16 hours
- [ ] A holiday on Wednesday inside a Monday-Friday range gives the runs Monday-Tuesday and Thursday-Friday
- [ ] A holiday whose `datePeriod` spans two days drops both days
- [ ] A day that a PENDING or an APPROVED request covers has kind `requested` and is in no run; a REJECTED request changes nothing
- [ ] Three working days cost 24 hours; a balance of 80 gives `before` 80, `cost` 24, `after` 56 and `sufficient` true
- [ ] A cost above the balance gives `sufficient` false with `allowNegativeBalance` false or missing, and true with `allowNegativeBalance` true
- [ ] In zone UTC the run 2026-03-09 to 2026-03-11 gives `startUtc` 2026-03-09T09:00:00Z and `endUtc` 2026-03-11T17:00:00Z
- [ ] In the zone the current specs use for daylight saving tests, a run on 2026-03-06 starts at 14:00:00Z and a run on 2026-03-09 starts at 13:00:00Z and ends at 21:00:00Z
- [ ] One policy with a balance is picked with no --policy; an ACTIVE policy with no balance entry is never picked
- [ ] Two policies with a balance and no --policy fail with the count message; `--policy` matches without regard to case; an unknown name fails
- [ ] A policy that counts in DAYS is refused
- [ ] `--to` before `--from`, a date that does not exist and a Saturday-Sunday range each fail with a clear message and no write
- [ ] A 401 on /user gives the region hint after exactly one call; update the 401 assertion in clockout-client.spec.ts
- [ ] A 403 and a 404 on the balance call each give the not-available message
- [ ] A holiday date in another format fails as an unexpected body
- [ ] A fake with 201 requests is read in two list POSTs; `requests: null` reads as an empty list
- [ ] `pto list` with no flags and a fixed `now` posts a window from 30 days before today to 365 days after today, as UTC instants of local midnight
- [ ] `complete("clockout", "")` ends with `pto`; `complete("clockout", "pto", "")` equals ["balance", "plan", "list"]; the tree `--check` passes
- [ ] zoned-date.spec.ts: `eachDate` covers one day, a month end and a year end, and throws when `to` is before `from`; `isWeekend` is true for Saturday and Sunday and false for Monday and Friday
- [ ] The output of each pto read verb does not contain the test key, `ws-1`, `user-1` or a policy id
- [ ] No spec calls the network: each one injects the fake fetch, and a path the fake does not know returns 404
- [ ] Every clockout spec that existed before this slice passes with no change to its assertions, except the 401 message
- [ ] Fixtures, test names and test data follow `## Privacy Rules` and `## Test Plan`

#### Acceptance Criteria
- [ ] Given an empty `region` and a key that lives on a subdomain host, when any verb that needs the key runs, then the error names plugins.clockout.settings.region and no second call is made
- [ ] Given `region` set to a valid subdomain, when `dg clockout pto balance` runs, then every request URL starts with `https://<region>.clockify.me/api/v1/`
- [ ] Given one policy with a balance of 80 hours, when `dg clockout pto plan --from <Monday> --to <Wednesday>` runs, then it prints one run of 3 days, `totalHours` 24 and `balance.after` 56, and it sends no write
- [ ] Given a range that holds a weekend and an assigned holiday, when `pto plan` runs, then those days are in `days` with kind `weekend` and `holiday` and in no run
- [ ] Given no flags, when `dg clockout pto list` runs, then the request body holds `statuses` ["ALL"] and the user's id
- [ ] `bun test` passes in pkg/common and pkg/skills-cli, clockout-skill.spec.ts passes in pkg/skills-test, and `tsc --noEmit` is clean

### Slice 2 — pto-request

#### Engineering
- [ ] Before any code, read `## Code Structure`, `## API Facts`, `## Open Decisions`, `## Assumptions`, `## Test Plan` and `## Privacy Rules` in this plan
- [ ] Add client method `createTimeOffRequest(workspace, policy, user, body)`: POST /workspaces/:id/time-off/policies/:id/users/:id/requests; never retried
- [ ] The request body is exactly `{ note, timeOffPeriod: { period: { start, end }, halfDay: false, timeZone } }`; `start` and `end` are the run's `startUtc` and `endUtc`; `timeZone` is the effective IANA zone; `note` is the plan's note or an empty string (see ASSUMED-8)
- [ ] Add `parsePtoPlan` to pto-plan.ts: `from`, `to`, `policy` and `runs: [{ start, end, days }]` are required; `timeZone` and `note` are optional; other keys are ignored, because the plan file is the `pto plan` output; errors read `plan.<field> ...` like `parsePlan`
- [ ] Register `request` under `pto`, between `plan` and `list`, with `--plan <file>` (required) and `--confirm`; regenerate tree.json and run its `--check`
- [ ] Confirm gate: without --confirm, throw `pto request needs --confirm. Nothing was written.` before the plan file, the credential or the network is read
- [ ] With --confirm, build the plan again from live data with the file's `from`, `to`, `policy` and `note`; when the policy or any run (`start`, `end`, `days`) differs from the file, throw `The live plan differs from the plan file. Run dg clockout pto plan again and get a new approval. Nothing was written.`
- [ ] Before any write, refuse a plan that is not `sufficient`: `The balance is too low: <cost>h requested, <before>h left. Nothing was written.` (see OPEN-6)
- [ ] Before the first write, check every window: `start` and `end` end in Z, their local minutes are 00 or 30, `timeZone` is not empty, and the first and last date are `work` days; a failed check throws and writes nothing
- [ ] Create the requests in date order, one POST for each run
- [ ] Read id, status and balanceDiff from each response (see ASSUMED-2); a missing status prints `UNKNOWN`; a missing balanceDiff prints null
- [ ] On success print `{ policy, created: [{ id, start, end, days, status, balanceDiff }] }`
- [ ] On a failed POST print `{ created, remaining }`, then throw `pto request stopped after <n> of <total> requests: <client error>. Clockify refuses non-working days, times off the half hour and a balance that is too low. Nothing was canceled.` (see OPEN-5)
- [ ] The effective time zone is `--time-zone`, then the plan's `timeZone`, then `time_zone`, then the system zone, through `effectiveTimeZone`
- [ ] Fixture: route the create POST, record its body, add `failTimeOffCreateAt`, and add each created request to the fake's request list with status APPROVED when the policy's `requiresApproval` is false and PENDING when it is true; `posted()` includes the create POST

#### Testing Criteria
##### Contracts
- [ ] Contract: the plan file is the `pto plan` output; `request` reads `from`, `to`, `timeZone`, `policy`, `note` and `runs[].start`, `runs[].end`, `runs[].days`, and rejects a file without them
- [ ] Contract: the POST body deep-equals `{ note, timeOffPeriod: { period: { start, end }, halfDay: false, timeZone } }`, and `start` and `end` match `^\d{4}-\d{2}-\d{2}T\d{2}:(00|30):00Z$`
- [ ] Contract: success prints `{ policy, created: [{ id, start, end, days, status, balanceDiff }] }`; a failure midway prints `{ created, remaining }` and exits non-zero
- [ ] Without --confirm the command exits non-zero, the message holds `--confirm`, and the fake recorded zero calls
- [ ] A plan with two runs sends two create POSTs in date order to the path of the picked policy and the user
- [ ] A run of 3 days sends one POST from the first day 09:00 local to the last day 17:00 local, and the output shows `balanceDiff` 24
- [ ] A policy with `requiresApproval` false gives status APPROVED; with true it gives PENDING
- [ ] A holiday added after the plan file was written makes `request` refuse with the differs message and zero create POSTs
- [ ] A request that now covers a planned day makes `request` refuse with zero create POSTs
- [ ] A balance below the cost makes `request` refuse with zero create POSTs
- [ ] A 400 on the second of three creates prints one created and two remaining, exits non-zero, sends exactly two create POSTs and sends no DELETE or PATCH
- [ ] A second run of the same plan file after that failure refuses with the differs message
- [ ] A create response with no status prints `UNKNOWN`
- [ ] `timeZone` in the body follows the order: --time-zone, plan, settings
- [ ] A missing --plan, a missing file and a file that is not JSON fail with the messages `readPlan` gives today
- [ ] No output and no error holds the test key, `ws-1`, `user-1` or a policy id
- [ ] `complete("clockout", "pto", "")` equals ["balance", "plan", "request", "list"]
- [ ] Fixtures, test names and test data follow `## Privacy Rules` and `## Test Plan`

#### Acceptance Criteria
- [ ] Given an approved plan file, when `dg clockout pto request --plan <file>` runs without --confirm, then nothing is read or written and the exit code is not zero
- [ ] Given a plan with one run from Monday to Wednesday, when `dg clockout pto request --plan <file> --confirm` runs, then one request is created and the output holds its id, its status and `balanceDiff` 24
- [ ] Given live data that changed after the plan was written, when `request --confirm` runs, then the CLI refuses and writes nothing
- [ ] Given a failure on the second request, when `request --confirm` runs, then the output lists what was created and what remains, and nothing is canceled
- [ ] `bun test` passes in pkg/skills-cli and `tsc --noEmit` is clean

### Slice 3 — pto-aware-week

#### Engineering
- [ ] Before any code, read `## Code Structure`, `## API Facts`, `## Open Decisions`, `## Assumptions`, `## Test Plan` and `## Privacy Rules` in this plan
- [ ] Add `timeOffDays(session, week)` to pto.ts: list the user's requests that overlap Monday 00:00 to Saturday 00:00 local, keep PENDING and APPROVED (see OPEN-8), and map each covered weekday to its status and its requested hours
- [ ] Reuse the slice 1 rule for the dates a request covers (period start through period end minus 1 ms, in the effective time zone)
- [ ] Requested hours of a request on a date: 8 when the period covers the date's whole 09:00 to 17:00 local window and `halfDay` is not true; 4 when `halfDay` is true (see ASSUMED-15); else the hours where the period overlaps that local date, at most 8 (see OPEN-14)
- [ ] Two requests on one date add their hours, at most 8
- [ ] Read the ACTIVE policies only when a request overlaps the week; a covered day counts only when its policy creates time entries automatically (see ASSUMED-4); a policy that is not in the list counts as automatic
- [ ] A time off day is a covered day with 8 requested hours; a partial day is a covered day with fewer than 8 requested hours
- [ ] A covered day under a policy with automatic creation off stays a normal day and needs 8h of entries
- [ ] A 403 or 404 from the time off list gives no time off days, so the weekly verbs behave as they do today (see OPEN-10); any other failure stops the command before a write
- [ ] Per-day rule in plan.ts: `assertExactDays` takes the requested hours for each date; a normal weekday must total exactly 8h; a time off day must have 0 proposed and a total of 0h (entries pending) or 8h (entries created)
- [ ] Partial day rule: the day must total exactly 8h, and its proposed entries must total at most 8h minus the requested hours; the day reaches 8h only after Clockify creates its entry
- [ ] preview and apply: a plan entry dated on a time off day fails before any write with `<Weekday> <date> has a time off request. Plan no entries for that day. Clockify creates them.`
- [ ] preview and apply: on a partial day, proposed entries above the limit fail before any write with `<Weekday> <date> has <r>h of time off. Plan at most <8-r>h for that day.`
- [ ] preview: each `dailyTotals` item for a time off day carries `timeOff: "pending"` or `timeOff: "created"`; the item for a partial day carries `timeOff: "partial"` and `timeOffHours`
- [ ] inspect: add the key `timeOff: [{ date, status, hours, entries }]`, where `hours` is the requested hours and `entries` is `pending`, `created` or `partial`
- [ ] verify: each time off day with 0h carries `timeOff: "PTO requested, entries pending"`; add the top-level key `pendingTimeOff` with those dates; `exact` keeps its meaning: every weekday totals exactly 8h
- [ ] verify: a partial day carries `timeOff: "PTO requested for <r>h"` and is never in `pendingTimeOff`
- [ ] apply: the check after the write passes when every weekday is exactly 8h or is in `pendingTimeOff`; in any other case the current error stays
- [ ] submit: while `pendingTimeOff` is not empty, refuse with `Time off entries for <dates> are not created yet. Nothing was submitted. Run verify again later.` (see OPEN-7)
- [ ] A time off day whose total is not 0h and not 8h fails with the current exact-day message
- [ ] The fake backend has no time off requests by default, so the specs that exist today pass; the one assertion that changes is the `inspect` key list in clockout-commands.spec.ts, which gains `timeOff`

#### Testing Criteria
##### Contracts
- [ ] Contract: `verify` prints `days[].timeOff` only on a time off day with 0h and on a partial day, and always prints `pendingTimeOff` and `exact`
- [ ] Contract: `inspect` prints `timeOff: [{ date, status, hours, entries }]`, an empty list when no request overlaps the week
- [ ] Contract: `preview` prints `timeOff` on the `dailyTotals` item of a time off day or a partial day, `timeOffHours` on a partial day, and neither key on a normal day
- [ ] verify: four exact days plus an APPROVED request on Wednesday with no Wednesday entry gives `exact` false, `pendingTimeOff` with Wednesday, 0 hours and the message on Wednesday
- [ ] verify: the same week with an 8h entry on Wednesday gives `exact` true and an empty `pendingTimeOff`
- [ ] verify with no request gives today's output plus `pendingTimeOff: []`
- [ ] preview: a plan with 8h on each of the other four days and nothing on the time off day passes
- [ ] preview and apply: a plan with an entry on the time off day fails with the time off message and sends zero write POSTs
- [ ] apply --confirm with a pending time off day writes the four other days, exits zero and prints `pendingTimeOff` in `verification`
- [ ] apply never posts a time entry whose date is a time off day; assert it over every create call
- [ ] submit --confirm with a pending time off day refuses and sends no submit POST
- [ ] submit --confirm sends the submit after the time off day holds 8h
- [ ] A PENDING request counts as a time off day; a REJECTED request does not
- [ ] A policy with automatic creation off: the day needs 8h like a normal day and a plan entry on it is allowed
- [ ] A 403 and a 404 from the time off list: one current case each of verify, preview, apply and submit gives the result it gives today
- [ ] A 500 from the time off list fails the command, and apply sends zero write POSTs
- [ ] A request that spans two weeks covers only this week's weekdays; a request that ends Friday 17:00 local does not cover Saturday
- [ ] In the daylight saving zone of the current specs, a request day lands on the right local date
- [ ] A time off day with 4h of entries fails with the exact-day message that names the day
- [ ] A request from 09:00 to 13:00 local on Wednesday makes a partial day with 4 requested hours
- [ ] Partial day with a 4h entry already on it: a plan with 4h there passes; a plan with 5h there fails with the limit message and sends zero write POSTs
- [ ] Partial day with no entry on it: a plan with 4h there fails the exact-day rule, and a plan with 8h there fails with the limit message
- [ ] A request with `halfDay: true` counts 4 hours; a request from local midnight to the next local midnight counts 8 hours and makes a time off day
- [ ] verify on a partial day prints `timeOff: "PTO requested for 4h"` and keeps the day out of `pendingTimeOff`
- [ ] Every clockout spec that existed before this slice passes; the one assertion that changes is the `inspect` key list, which gains `timeOff`
- [ ] Fixtures, test names and test data follow `## Privacy Rules` and `## Test Plan`

#### Acceptance Criteria
- [ ] Given an approved request for Wednesday and no entry that day, when `dg clockout verify` runs, then Wednesday shows `PTO requested, entries pending` and is not reported as a plain gap
- [ ] Given that week, when `apply --confirm` runs a plan that leaves Wednesday empty, then it writes the other four days and exits zero
- [ ] Given that week, when a plan holds any entry on Wednesday, then preview and apply refuse and nothing is written
- [ ] Given Clockify created the Wednesday entries, when `verify` runs, then `exact` is true
- [ ] Given a workspace without time off, when `verify` runs, then the output equals today's output plus an empty `pendingTimeOff`
- [ ] `bun test` passes in pkg/skills-cli and `tsc --noEmit` is clean

### Slice 4 — pto-skill-docs

#### Engineering
- [ ] Before any text, read `## Code Structure`, `## Open Decisions`, `## Token Budget Impact` and `## Privacy Rules` in this plan, and the final code of slices 1 to 3
- [ ] SKILL.md frontmatter description becomes `Plan, apply, verify and submit a weekly Clockify timesheet from Outlook and GitHub evidence, or request PTO: /dg:clockout [--week YYYY-MM-DD | pto].` (see OPEN-13); `allowed-tools` does not change
- [ ] SKILL.md Usage and Flags name `pto`
- [ ] SKILL.md gets a `## PTO` section of at most 12 lines: it points to references/pto.md and states the gates: nothing reaches Clockify before the user approves, `pto request` always carries --confirm and only after approval, and a CLI refusal is relayed word for word
- [ ] SKILL.md weekly steps: a day with a time off request shows `PTO` in the plan table and gets no entries; each other day totals 8.0
- [ ] SKILL.md totals rule: the table shows the planned hours and the PTO hours for the week, and they add up to 40.0; change the 8h and 40h sentences and their assertions in clockout-skill.spec.ts to match
- [ ] SKILL.md hard gates: never plan an entry on a time off day; report `PTO requested, entries pending` from verify as printed; do not submit while `pendingTimeOff` is not empty
- [ ] Write references/pto.md: the steps balance, plan, table, STOP for approval, save, request, report and list
- [ ] references/pto.md: the plan table shows each date with its kind, the runs, the hours and the balance before and after
- [ ] references/pto.md: save the `pto plan` output unchanged to the path that `dg stash -u clockout .json` prints; that file is the only file `pto request` reads
- [ ] references/pto.md: an approval table: `approve` or `looks good` runs `pto request --plan <file> --confirm`; approval with a condition or unclear wording stops and asks
- [ ] references/pto.md: after the request, report id, status and balanceDiff for each request, say that a request needs an approver when `requiresApproval` is true, and say that Clockify creates the time entries later
- [ ] references/pto.md: on `created` and `remaining`, report both and never run `pto request` again with the same plan file; plan the remaining days again
- [ ] references/pto.md: an output key table for `pto balance`, `pto plan`, `pto request` and `pto list`
- [ ] references/workflow.md: add `timeOff`, `timeOffHours` and `pendingTimeOff` to the output key table, add the rule to skip time off days in categorization, and state the per-day rule for a time off day
- [ ] references/workflow.md: a day marked `partial` takes at most 8h minus `timeOffHours`; plan it only after Clockify's entry exists, and tell the user that the week waits until then
- [ ] Every skill file uses placeholders such as `<policy>`, `<subdomain>`, `<IANA-zone>` and `<file>`; no Area/City zone literal, no host name, no home path and no email
- [ ] Add `clockout/references/pto.md` to pkg/common/__tests__/installed-skill-files.ts and change the file count in clockout-skill.spec.ts from 4 to 5
- [ ] Update docs/runbooks/clockout.md with /dg:runbook: the purpose line, the time off day rule in `What it does`, the `region` row (a regional or corporate subdomain), a Verify step for `dg clockout pto balance`, an Operate section `Request PTO`, and `last_verified`
- [ ] Runbook errors: one section for each new message from slices 1 to 3, quoted exactly as the code prints it
- [ ] Runbook Roll back: withdraw a request in Clockify; the CLI never cancels a request. Runbook FAQ: why verify says `PTO requested, entries pending`, and why a 401 names `region`
- [ ] Update docs/runbooks/INDEX.md when the runbook purpose line changes
- [ ] docs/config.md: the `region` row says regional or corporate subdomain and names the 401 symptom
- [ ] docs/DEVELOPER.md: add the four pto verbs to the `dg clockout` table, the pto plan file shape and the per-day rule for a time off day
- [ ] README.md and plugins/dg/skills/README.md: the clockout rows mention PTO and keep the backtick form the index spec matches
- [ ] Run `bun run scripts/skill-tokens.ts`, set `descriptions` in scripts/skill-token-budgets.json to the measured value, and put `Budget-Increase: skill-token-budgets:descriptions 2491 -> <measured> because the clockout description names PTO` in the build PR body
- [ ] Keep these byte ceilings: SKILL.md at most 6400 bytes, references/pto.md at most 3600 bytes, references/workflow.md at most 4200 bytes

#### Testing Criteria
##### Contracts
- [ ] Contract: SKILL.md names every top-level `dg clockout` subcommand in completion/tree.json and no other; the list now holds `pto`
- [ ] Contract: references/pto.md names every `dg clockout pto <verb>` in the nested list of completion/tree.json and no other
- [ ] Contract: references/pto.md names the plan keys and each output key of the four pto verbs in backticks
- [ ] references/pto.md holds a STOP line before `pto request` and the sentence that `pto request` always carries `--confirm`
- [ ] references/pto.md says never to run `pto request` again with the same plan file
- [ ] SKILL.md holds the literal `PTO requested, entries pending` and the rule that a time off day gets no entries
- [ ] SKILL.md states that planned hours plus PTO hours total 40.0, and the current 8h and 40h tests pass with the new wording
- [ ] references/workflow.md holds `timeOff`, `timeOffHours` and `pendingTimeOff` in backticks
- [ ] The check for a home path, an Area/City zone literal and an email passes over all 5 skill files
- [ ] installed-skill-files and the skill index specs pass
- [ ] The frontmatter test passes: the description is 20 to 200 characters and `allowed-tools` is unchanged
- [ ] `bun run scripts/skill-tokens.ts --gate` passes with the new `descriptions` value
- [ ] clockout-skill.spec.ts asserts the three byte ceilings
- [ ] The approval wording tests cover approve, a conditional approval and unclear wording for PTO
- [ ] Fixtures, test names and test data follow `## Privacy Rules` and `## Test Plan`

#### Acceptance Criteria
- [ ] Given the plugin is installed, when the user asks for PTO from one date to another, then the skill shows the working days, the dropped days, the hours and the balance afterward, and writes nothing before approval
- [ ] Given the user approves, when the skill continues, then it runs `pto request` with --confirm and reports id, status and balanceDiff for each request
- [ ] Given a week with a time off day, when the user runs /dg:clockout, then the plan table shows PTO for that day and no entry is planned on it
- [ ] Given `verify` prints a date in `pendingTimeOff`, when the skill reports, then it says `PTO requested, entries pending` and does not submit
- [ ] The runbook has one section for each new error message, and each quoted message equals the string in the code
- [ ] A search of the changed files finds no company, project, person, workspace, policy or host name, no time zone of the user, no email and no personal path
- [ ] pkg/skills-test passes and the skill token gate passes

## Slice Summaries

## Agent Notes

## Issues Remediation

## Runbook

Runbook: update docs/runbooks/clockout.md — four new verbs, new error messages, the `region` setting for a subdomain host, and a new state to explain (time off entries pending)

## Code Structure

### Session module

- **Decision:** `Session`, `connect` and `isoSeconds` live in one module that the weekly flow and the pto flow both import.
- **Home:** `pkg/skills-cli/src/clockout/session.ts`
- **Rationale:** In slice 3 `index.ts` needs `timeOffDays` from `pto.ts`, and `pto.ts` needs `connect`. A shared module prevents an import cycle.
- **Alternatives:** Export them from `index.ts` — gives a cycle between `index.ts` and `pto.ts`; a second connect in `pto.ts` — copies the key and workspace logic.
- **Applies to:** slices 1, 2, 3

### PTO modules

- **Decision:** Pure time off rules live in `pto-plan.ts`. The command flow and `timeOffDays` live in `pto.ts`. The HTTP calls stay in `client.ts`.
- **Home:** `pkg/skills-cli/src/clockout/pto-plan.ts`, `pkg/skills-cli/src/clockout/pto.ts`, `pkg/skills-cli/src/clockout/client.ts`
- **Rationale:** It mirrors the current split of `plan.ts` (pure) and `index.ts` (flow), so the rules get unit tests with no fake fetch.
- **Alternatives:** One `pto.ts` file — mixes rules and I/O; a `pto/` folder — more structure than four verbs need.
- **Applies to:** slices 1, 2, 3

### PTO plan file and CLI output

- **Decision:** The plan file is the `pto plan` output, saved unchanged. It holds names, never ids. `pto request` reads `from`, `to`, `timeZone`, `policy`, `note` and `runs[].start`, `runs[].end`, `runs[].days`, builds the plan again from live data, and refuses on any difference. Output keys: `pto balance` prints `balances`; `pto plan` prints `from`, `to`, `timeZone`, `policy`, `timeUnit`, `requiresApproval`, `note`, `days`, `runs`, `totalHours` and `balance`; `pto request` prints `policy` and `created`, or `created` and `remaining`; `pto list` prints `from`, `to`, `timeZone` and `requests`.
- **Home:** `pkg/skills-cli/src/clockout/pto-plan.ts` (types), `plugins/dg/skills/clockout/references/pto.md` (the documented contract)
- **Rationale:** The approval binds to what the user saw. The agent saves one JSON object and cannot change a date by mistake, and a changed live state stops the write. It mirrors `preview` and `apply`.
- **Alternatives:** `request --from --to` with no file — the write could differ from the approved table; a plan file that the agent builds by hand — a wrong date could be copied; ids in the file — a stale id could be used.
- **Applies to:** slices 1, 2, 4

### Time off day rule and weekly output keys

- **Decision:** A time off day is a weekday that a PENDING or APPROVED request of the user covers for 8 hours, under a policy that creates time entries automatically. It takes no plan entry and must total 0h (entries pending) or 8h (entries created). A partial day has fewer than 8 requested hours: it must total exactly 8h and takes plan entries up to 8h minus the requested hours. New keys: `inspect` prints `timeOff`; `preview` prints `dailyTotals[].timeOff` and `dailyTotals[].timeOffHours`; `verify` prints `days[].timeOff` and `pendingTimeOff`. `exact` keeps its meaning: every weekday totals exactly 8h.
- **Home:** `pkg/skills-cli/src/clockout/plan.ts` (the rule), `pkg/skills-cli/src/clockout/pto.ts` (`timeOffDays`), `plugins/dg/skills/clockout/references/workflow.md` (the documented keys)
- **Rationale:** Clockify creates the PTO entries later. A second entry from `apply` would count the hours twice, and a 0h day is not a gap.
- **Alternatives:** Count a time off day as 8h in `exact` — `submit` would send a week that does not hold 40h yet; let the skill skip the day with no CLI guard — a wrong plan would still be written.
- **Applies to:** slices 3, 4

### Error text

- **Decision:** A client error holds the method, a path template with no id, and the status. The CLI never reads the text of an error body. Flow code adds the hint: the `region` hint on a 401 from `/user`, the not-available text on a 403 or 404 from a time off call, and the likely causes on a failed create.
- **Home:** `pkg/skills-cli/src/clockout/client.ts` (the error), `pkg/skills-cli/src/clockout/session.ts` and `pkg/skills-cli/src/clockout/pto.ts` (the hints)
- **Rationale:** An error body can repeat a key or a name. The current specs prove that no body text reaches the output.
- **Alternatives:** Print Clockify's message — it can put names into an agent transcript; read the numeric error code — the codes for the time off errors are not confirmed.
- **Applies to:** slices 1, 2, 3

## API Facts

Source A: another session checked these against the live Clockify API on 2026-12-14. Source B: the public Clockify API reference, read on 2026-12-15. Anything that is in neither source is in Assumptions. `{ws}` is the workspace id and `{uid}` is the user id; both come from GET /user or from config, never from the repo.

Source A (checked live):

- **A1 Host.** A workspace on a regional or corporate subdomain refuses the key on the default host: the API answers `Api key does not exist` with code 4003, and GET /user gives 401. The base URL for such a workspace is `https://<subdomain>.clockify.me/api/v1`. Never hard-code the subdomain.
- **A2 Balance.** GET /workspaces/{ws}/time-off/balance/user/{uid} returns `balances[]`. Each item has `policyName`, `balance`, `used`, `total` and `timeUnit`.
- **A3 Policies.** GET /workspaces/{ws}/time-off/policies?status=ACTIVE. A workspace can hold several PTO tiers. The right policy is the one that has a balance for the user in the balance call, not a policy picked by name.
- **A4 Holidays.** GET /workspaces/{ws}/holidays/in-period?assigned-to={uid}&start=<UTC>Z&end=<UTC>Z returns items with `datePeriod.startDate` and `datePeriod.endDate`. `automaticTimeEntryCreation: true` on a holiday means Clockify fills in the holiday time itself.
- **A5 Create.** POST /workspaces/{ws}/time-off/policies/{policyId}/users/{uid}/requests with the body `{"note":"...","timeOffPeriod":{"period":{"start":"<UTC>Z","end":"<UTC>Z"},"halfDay":false,"timeZone":"<IANA-zone>"}}`.
  - Without `timeZone` the API returns a datetime format error.
  - A time without Z is refused.
  - `start` and `end` are the UTC instants of 09:00 and 17:00 local. A local-midnight start reads as the day before and fails with `Requested start or end date are non-working days`.
  - Times must be on a half hour or a full hour.
  - One request covers a run of working days at 8 hours each: 3 days gave `balanceDiff` 24.0. Split runs at weekends and holidays.
  - On a policy with `approve.requiresApproval: false` the status is APPROVED at once.
- **A6 List.** POST /workspaces/{ws}/time-off/requests with `{"start":"<UTC>Z","end":"<UTC>Z","users":["{uid}"],"statuses":["ALL"],"pageSize":200}`. Without `statuses: ["ALL"]` the call returned 0 requests.
- **A7 Time entries.** The policy's `automaticTimeEntryCreation` creates the time entries on the PTO project, but not at once.

Source B (public API reference):

- **B1** The list body takes `page` (default 1, at most 1000) and `pageSize` (1 to 200). The response is `{ count, requests }`, and `requests` can be null. `statuses` takes PENDING, APPROVED, REJECTED and ALL.
- **B2** A time off request has `id`, `policyId`, `userId`, `note`, `createdAt`, `balanceDiff`, `status` (an object) and `timeOffPeriod` (an object).
- **B3** A policy has `id`, `name`, `timeUnit` (DAYS or HOURS), `allowHalfDay`, `allowNegativeBalance` (a boolean), `approve` (an object), `archived`, `automaticTimeEntryCreation` (an object on a policy) and `negativeBalance`.
- **B4** A holiday has `name`, `datePeriod` (an object), `occursAnnually` and `automaticTimeEntryCreation` (a boolean on a holiday).
- **B5** The holidays call needs `assigned-to`, `start` and `end`; the documented time format is `yyyy-MM-ddThh:mm:ssZ`.

## Open Decisions

No human answered these. The planner could not ask. Each checklist above follows the recommendation, so the bundle can be built as it is. If the human picks another option, change the named items before the build. Answer on the spec PR.

- **[OPEN] OPEN-1. Host setting.** Options: (a) reuse `plugins.clockout.settings.region`; (b) add a new `plugins.clockout.settings.api_host`. Recommendation: (a). `apiBaseUrl` in `config.ts` already builds `https://<region>.clockify.me/api/v1` and checks the value, and the current reads use it. A second key gives two names for one value. Changes if (b): slice 1 config and the 401 hint text; slice 4 docs/config.md and the runbook.
- **[OPEN] OPEN-2. Several policies with a balance.** Options: (a) require `--policy <name>` when more than one policy has a balance; (b) pick the largest balance; (c) pick the first. Recommendation: (a). A wrong pick spends the wrong balance. Changes: slice 1 policy pick items and tests.
- **[OPEN] OPEN-3. A policy that counts in days.** Options: (a) refuse every unit except HOURS; (b) support DAYS at a cost of 1 for each working day. Recommendation: (a). Only an hours policy was checked live (3 days gave 24.0). Changes: slice 1 unit item, balance math and tests; Scope Excluded.
- **[OPEN] OPEN-4. A day in the range that a request already covers.** Options: (a) `pto plan` drops the day and marks it `requested`, and `pto request` refuses when live data differs from the plan file; (b) refuse the whole range; (c) do nothing and let Clockify refuse. Recommendation: (a). It prevents a duplicate request and shows why a day was dropped. Changes: slice 1 day classes; slice 2 differs check.
- **[OPEN] OPEN-5. A failure after some requests were created.** Options: (a) stop, print `created` and `remaining`, exit non-zero, cancel nothing and retry nothing; (b) cancel the created requests. Recommendation: (a). It mirrors `apply`, and the CLI has no cancel verb. Changes: slice 2 failure item and tests; Scope Excluded.
- **[OPEN] OPEN-6. A balance that is too low.** Options: (a) `pto plan` prints `sufficient: false` and exits zero, and `pto request` refuses unless the policy has `allowNegativeBalance: true`; (b) do not check and let Clockify refuse; (c) always refuse a negative balance. Recommendation: (a). A refusal before the first write prevents a plan that is created in part. Changes: slice 1 `sufficient` item; slice 2 balance item.
- **[OPEN] OPEN-7. `submit` while time off entries are pending.** Options: (a) refuse until Clockify creates the entries; (b) submit with fewer than 40h. Recommendation: (a). The week does not hold 40h yet, and today's `submit` refuses such a week too. Changes: slice 3 submit item and tests; slice 4 skill gate and runbook.
- **[OPEN] OPEN-8. A request that still waits for an approver (PENDING).** Options: (a) PENDING and APPROVED both make a time off day; (b) only APPROVED does. Recommendation: (a). It is the safe side against double hours. A rejected request stops counting, and the day shows as a normal gap. Changes: slice 1 `requested` class; slice 3 `timeOffDays`.
- **[OPEN] OPEN-9. Holidays in the weekly verbs.** Options: (a) leave inspect, preview, apply, verify and submit as they are for holidays; (b) treat an assigned holiday with automatic creation like a time off day. Recommendation: (a) for this bundle. The request names PTO only, and no one checked when Clockify creates holiday entries. Plan (b) as a follow-up if a holiday week shows the same gap. Changes if (b): slice 3 gains a holiday read and tests; Scope Excluded.
- **[OPEN] OPEN-10. A workspace or key with no access to time off.** Options: (a) the weekly verbs treat a 403 or 404 as no time off days and work as they do today, and the pto verbs fail with the not-available text; (b) every verb fails. Recommendation: (a). Today's `verify` must keep working where time off is not available. The statuses are in ASSUMED-10. Changes: the 403 and 404 items in slices 1 and 3.
- **[OPEN] OPEN-11. A read-only live check during the build.** Options: (a) after slice 1 the builder runs `pto balance`, `pto plan` and `pto list` against the real workspace, only when the human says so, and puts no output into the repo, a commit or a PR; (b) the human runs them and reports which assumptions hold; (c) no live check, the fake only. Recommendation: (b), or (a) when the human allows it. The Assumptions list holds response shapes that only a live read can confirm. No option lets an agent run `pto request --confirm` without the user's approval in that session. Changes: none in code; it decides when the ASSUMED items close.
- **[OPEN] OPEN-12. Default window of `pto list`.** Options: (a) 30 days before today to 365 days after today; (b) the current calendar year; (c) make `--from` and `--to` required. Recommendation: (a). It shows recent and planned time off with no flags. Changes: slice 1 list item and test.
- **[OPEN] OPEN-13. Skill description.** Options: (a) name PTO in the frontmatter description and raise the `descriptions` budget from 2491 to the measured value (2496 on 2026-12-15); (b) leave the description and spend no budget. Recommendation: (a). The description is what starts the skill on a PTO request. Changes: slice 4 description item, budget item and the Budget-Increase line.
- **[OPEN] OPEN-14. A request for part of a day (a half day or some hours), made in the Clockify UI.** Options: (a) the day stays a normal day that must total 8h, the CLI caps its plan entries at 8h minus the requested hours, and the week waits until Clockify creates its entry; (b) as (a), but `preview` and `apply` also accept the day at 8h minus the requested hours, so the week does not wait; (c) treat it like a full time off day; (d) ignore the request, as the CLI does today. Recommendation: (a). The day can reach 8h, the CLI never adds hours that Clockify will add, and the CLI does not have to guess whether Clockify's entry exists. Option (c) blocks the worked hours of that day. Option (d) lets a plan count the hours twice. Changes: the requested-hours, partial-day and limit items and tests in slice 3; the `partial` rule in slice 4.

## Assumptions

No one confirmed these. Each one is "confirm at build": read the public Clockify API reference first, then use the live check that OPEN-11 allows. The code must fail closed with an unexpected-body error when a shape differs. Do not invent a field name. When a shape differs, stop, record the real shape under Agent Notes, and change the fake to match.

- **[ASSUMED] ASSUMED-1.** The list response is `{ count, requests }`, and each request holds its period at `timeOffPeriod.period.start` and `timeOffPeriod.period.end` as UTC instants. Source B gives the envelope; the period fields come from the create body.
- **[ASSUMED] ASSUMED-2.** The create response is one request object with `id` and `balanceDiff` at the top level and the state at `status.statusType`. Source B shows `status` as an object and names no field in it.
- **[ASSUMED] ASSUMED-3.** Each `balances[]` item carries `policyId`, and the balance joins to the policy on that id. If the item has no id, join on the exact `policyName` and fail when two ACTIVE policies share that name.
- **[ASSUMED] ASSUMED-4.** On a policy, an `automaticTimeEntryCreation` value that is not null and does not say it is off means on. Source A shows `true` on a holiday. Source B shows an object on a policy and names no field in it.
- **[ASSUMED] ASSUMED-5.** `datePeriod.startDate` and `datePeriod.endDate` are plain `YYYY-MM-DD` values, and the end date is part of the holiday.
- **[ASSUMED] ASSUMED-6.** A request made in the Clockify UI can end at local midnight; "period end minus 1 ms" then gives the right last day. The effective time zone is used for every request, not the request's own `timeZone`.
- **[ASSUMED] ASSUMED-7.** The entries that Clockify creates for time off are in GET time-entries for the user, start on the time off date in the effective zone, and count toward the day's total.
- **[ASSUMED] ASSUMED-8.** The create call accepts an empty `note`.
- **[ASSUMED] ASSUMED-9.** The policies GET takes `page` and `page-size` like the other list GETs.
- **[ASSUMED] ASSUMED-10.** A workspace or key with no access to time off answers 403 or 404 on the time off calls.
- **[ASSUMED] ASSUMED-11.** The half-hour rule applies to the local time in `timeZone`. A zone with a 45-minute offset is not checked.
- **[ASSUMED] ASSUMED-12.** The working days are Monday to Friday and a full day is 8 hours from 09:00 to 17:00 local, as the weekly verbs already assume.
- **[ASSUMED] ASSUMED-13.** `pto` works as a commander group under `clockout`. `treeOf` and `completeWords` in `pkg/common/src/completion.ts` walk any depth, but `tree.json` holds no two-level group today. Slice 1 proves it first.
- **[ASSUMED] ASSUMED-14.** One more call in each weekly verb is acceptable: the request list, plus one policies GET only when a request overlaps the week.
- **[ASSUMED] ASSUMED-15.** A request with `halfDay: true` takes 4 hours of its date. This CLI never creates one; the rule covers requests made in the Clockify UI.

## Test Plan

The per-slice Testing Criteria above are the test list. This section fixes how the tests run.

- **Mocked HTTP only.** Every spec goes through `fakeFetch` in `pkg/skills-cli/__tests__/clockout-fixtures.ts`, injected as `deps.fetch`. No spec uses the global fetch. A path that the fake does not know returns 404. No test makes a live call.
- **Fake backend.** Slice 1 adds balances, policies, holidays and time off requests, plus a failure status for each time off path. Slice 2 adds the create route and `failTimeOffCreateAt`. The default backend has no time off requests, so the current specs do not change.
- **Reads and writes.** The time off list is a POST that reads. The fake routes it before the entry-create branch. `posted()` counts writes only: time entry creates, the timesheet submit and time off creates. A "zero writes" assertion must fail when a time off create is sent.
- **Confirm gate.** `pto request` without --confirm asserts that the fake recorded zero calls, as the current `apply` and `submit` gate specs do.
- **Spec files.** `clockout-pto-plan.spec.ts` for the pure rules and `clockout-pto.spec.ts` for the verbs through `runPto`. Weekly cases go into `clockout-commands.spec.ts`, and client cases into `clockout-client.spec.ts`. Each name matches `clockout-*.spec.ts`.
- **Test key.** New specs import `API_KEY` from `clockout-fixtures.ts` and hold no key-like literal. `.gitleaks.toml` allows the fake key only in that file.
- **Time.** Inject `now` through `ClockoutDeps`. Use the daylight saving zone of the current specs for zone cases.
- **Order.** Write the Contracts tests of a slice first and see them fail, then write the code.
- **Commands.** In `pkg/common`, `pkg/skills-cli` and `pkg/skills-test`: `bun test` and `bun run lint` (`tsc --noEmit`). At the repo root: `bun scripts/completion-trees.ts --check` and `bun run scripts/skill-tokens.ts --gate`.
- **Live check.** It is outside the test suite and needs the human's answer to OPEN-11.

## Token Budget Impact

Measured on origin/master at commit a58a25b5 with `bun run scripts/skill-tokens.ts`. The script counts tokens as bytes divided by 4, rounded up.

| Item | Now | After | Gate |
|---|---|---|---|
| `descriptions` (the frontmatter of every SKILL.md) | 2490 tokens (9960 bytes); budget 2491 | 2496 tokens when the clockout description grows by 22 bytes | `scripts/skill-token-budgets.json`; needs a raise and a Budget-Increase line |
| clockout `SKILL.md` | 5442 bytes, about 1361 tokens | at most 6400 bytes, about 1600 tokens | none; clockout is in no `perFlow` budget |
| `references/workflow.md` | 3519 bytes, about 880 tokens | at most 4200 bytes, about 1050 tokens | none |
| `references/pto.md` | new | at most 3600 bytes, about 900 tokens | none |
| `references/calendar.md` | 2335 bytes, about 584 tokens | no change | none |

- A weekly run loads about 410 more tokens than today (`SKILL.md` and `workflow.md`).
- A PTO run loads `SKILL.md` and `pto.md`: about 2500 tokens. It does not need `workflow.md` or `calendar.md`.
- The headroom under the `descriptions` budget is 1 token, so any longer description needs the raise. Set the budget to the value measured at build time; another skill can change the total first.
- The build PR body must hold this line with the measured value: `Budget-Increase: skill-token-budgets:descriptions 2491 -> <measured> because the clockout description names PTO`. PR 281 used the same key form.
- Add no `perFlow` entry for clockout. `clockout-skill.spec.ts` asserts the three byte ceilings in the table.
- The spec PR changes no skill file and needs no Budget-Increase line.

## Privacy Rules

dg-ai is a public repository. These rules are hard rules for code, tests, fixtures, skill text, docs, commit messages and PR bodies.

- No company, project, person, workspace, policy or host name. No time zone of the user. No email. No personal path.
- Use placeholders in text and samples: `<subdomain>`, `<policy>`, `<IANA-zone>`, `<credential-name>`, `<file>`.
- Fixtures reuse the neutral values in `pkg/skills-cli/__tests__/clockout-fixtures.ts`: `ws-1`, `user-1`, `Project A`, zone `UTC` and the test key constant. New values follow that pattern: `Policy A`, `Policy B`, `pol-a`, `Holiday A`, `req-1`.
- For a region test, reuse the value that `clockout-config.spec.ts` already uses. For a daylight saving test, reuse the zone that the current clockout specs already use. Add no other zone and no other host.
- A skill file holds no Area/City zone literal. `clockout-skill.spec.ts` checks that, and the check must cover the new `references/pto.md`.
- Never print or store the API key. The fake puts the test key into error bodies to prove that no body text reaches the output. Keep that behavior for the new time off paths.
- stdout holds no workspace id, user id or policy id. It holds a request id, because the user needs it.
- Do not put live output (a balance, a policy name, a holiday name, a request id) into the repo, a commit or a PR.
