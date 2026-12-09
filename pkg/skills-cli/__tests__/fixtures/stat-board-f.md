# Board F sample for the slice 4 golden test

This sample follows the row rules of slice 4 (`board-f-render`). It replaces the terminal
text of design board F as the test source, because board F holds invented data that the
rules cannot produce (plan order 56, 51, 53; a free-text `unblocks` line; `go 50`; two
different icons in YOU CAN; a `star` hint). It also has the STUCK block and the
`dg stat log` hint that were approved after board F.

Copy this file into the spec bundle as `board-f-sample.md`.

## Fixed inputs

- Time zone of the test: `TZ=UTC`.
- `now`: 2026-12-08 16:30.
- Session id: `s-sample`. Repo: `/home/u/code/dg-ai`. Started: 2026-12-08 09:45.
- Stored `last_seen_at` before the view: 2026-12-08 14:20.
- No bg job. No older session.

## Items

| id | kind | text | status | status_at | done_at | after | pinned | ask (action / reply / blocking / ask_at) |
|---|---|---|---|---|---|---|---|---|
| 1 | task | Reload dg-ai-extension | queued | 09:45 | - | - | no | Reload dg-ai-extension in chrome://extensions / go / yes / 14:20 |
| 2 | task | Clean up 4 worktrees, close bundle 030 | queued | 09:50 | - | 1 | no | - |
| 3 | task | #288 Outlook zone + #289 mcas.ms snapshot | queued | 09:55 | - | - | no | - |
| 4 | task | Pick a stat design on the canvas | queued | 10:00 | - | - | no | Pick a stat design on the canvas, or comment there / picked / no / 10:00 |
| 5 | workflow | C# phone listener, slice 4 of 6 | running | 14:25 | - | - | yes | - |
| 6 | task | Push C# listener branch, open draft PR | queued | 10:10 | - | 5 | no | - |
| 7 | agent | dg:foreman stat options | done | 14:31 | 14:31 | - | no | - |
| 8 | task | Publish canvas with 5 options | done | 14:40 | 14:40 | - | no | - |
| 9 | task | Merge #273 (Dependabot) | queued | 15:10 | - | - | no | Merge #273 (Dependabot) / merge 273 / no / 15:10 |
| 10 | agent | dg:arch stat options | running | 16:21 | - | - | no | - |
| 11 | task | Rebase the docs branch | parked | 16:24 | - | 6 | no | - |
| 12 | task | Run the e2e suite | failed | 16:28 | - | - | no | - |

## Events (all 17, oldest first)

| at | kind | seq | text |
|---|---|---|---|
| 09:45 | add | 1 | Reload dg-ai-extension |
| 09:50 | add | 2 | Clean up 4 worktrees, close bundle 030 |
| 09:55 | add | 3 | #288 Outlook zone + #289 mcas.ms snapshot |
| 10:00 | add | 4 | Pick a stat design on the canvas |
| 10:05 | add | 5 | C# phone listener, slice 4 of 6 |
| 10:10 | add | 6 | Push C# listener branch, open draft PR |
| 13:00 | add | 7 | dg:foreman stat options |
| 13:10 | add | 8 | Publish canvas with 5 options |
| 14:25 | running | 5 | C# phone listener, slice 4 of 6 |
| 14:31 | done | 7 | dg:foreman stat options |
| 14:40 | done | 8 | Publish canvas with 5 options |
| 15:10 | add | 9 | Merge #273 (Dependabot) |
| 16:21 | add | 10 | dg:arch stat options |
| 16:22 | add | 11 | Rebase the docs branch |
| 16:24 | parked | 11 | Rebase the docs branch |
| 16:26 | add | 12 | Run the e2e suite |
| 16:28 | failed | 12 | Run the e2e suite |

The first 8 events are at or before 14:20. The view does not print them. `dg stat log` prints them.
The ask on item 1 was set at 14:20 with `dg stat ask`. An ask writes no event.

## Expected: `dg stat checklist`

```text
This session · dg-ai · started 09:45 · you last looked 14:20

YOU MUST (1) · work is stopped until you act
  1 👉 Reload dg-ai-extension in chrome://extensions
        then reply "go" · waiting 2 h 10 m
        unblocks: 2

YOU CAN (2) · nothing waits on these
  4 💬 Pick a stat design on the canvas, or comment there · reply "picked"
  9 💬 Merge #273 (Dependabot) · reply "merge 273"

NEXT (agent's plan, in order)
  1 ⏳ 2 Clean up 4 worktrees, close bundle 030   after 1
  2 ⏳ 3 #288 Outlook zone + #289 mcas.ms snapshot
  3 ⏳ 6 Push C# listener branch, open draft PR   after 5

STUCK (2)
  11 ⏸️ Rebase the docs branch   after 6
  12 ❌ Run the e2e suite

RUNNING NOW (this session only)
  5 🔄 ⭐ workflow  C# phone listener, slice 4 of 6 · 2 h 05 m
  10 🔄    agent     dg:arch stat options · 9 m

SINCE YOU LAST LOOKED (14:20)
  14:25 🔄 5 C# phone listener, slice 4 of 6
  14:31 ✅ 7 dg:foreman stat options
  14:40 ✅ 8 Publish canvas with 5 options
  15:10 ➕ 9 Merge #273 (Dependabot)
  16:21 ➕ 10 dg:arch stat options
  16:22 ➕ 11 Rebase the docs branch
  16:24 ⏸️ 11 Rebase the docs branch
  16:26 ➕ 12 Run the e2e suite
  16:28 ❌ 12 Run the e2e suite

Reply: go · picked · merge 273 · full day: dg stat log
```

## Expected: `dg stat checklist --plain`

```text
This session - dg-ai - started 09:45 - you last looked 14:20

YOU MUST (1) - work is stopped until you act
  1 must Reload dg-ai-extension in chrome://extensions
        then reply "go" - waiting 2 h 10 m
        unblocks: 2

YOU CAN (2) - nothing waits on these
  4 can Pick a stat design on the canvas, or comment there - reply "picked"
  9 can Merge #273 (Dependabot) - reply "merge 273"

NEXT (agent's plan, in order)
  1 queued 2 Clean up 4 worktrees, close bundle 030   after 1
  2 queued 3 #288 Outlook zone + #289 mcas.ms snapshot
  3 queued 6 Push C# listener branch, open draft PR   after 5

STUCK (2)
  11 parked Rebase the docs branch   after 6
  12 failed Run the e2e suite

RUNNING NOW (this session only)
  5 running * workflow  C# phone listener, slice 4 of 6 - 2 h 05 m
  10 running    agent     dg:arch stat options - 9 m

SINCE YOU LAST LOOKED (14:20)
  14:25 running 5 C# phone listener, slice 4 of 6
  14:31 done 7 dg:foreman stat options
  14:40 done 8 Publish canvas with 5 options
  15:10 added 9 Merge #273 (Dependabot)
  16:21 added 10 dg:arch stat options
  16:22 added 11 Rebase the docs branch
  16:24 parked 11 Rebase the docs branch
  16:26 added 12 Run the e2e suite
  16:28 failed 12 Run the e2e suite

Reply: go - picked - merge 273 - full day: dg stat log
```

## Expected: `dg stat checklist --long` (fields are tab-separated)

```text
ORDER	OWNER	STATUS	WORK	DETAIL	PR/MR	ETA
7	-	done	dg:foreman stat options	-	-	-
8	-	done	Publish canvas with 5 options	-	-	-
1	user	blocked-user	Reload dg-ai-extension	-	-	-
2	agent	queued	Clean up 4 worktrees, close bundle 030	-	-	-
3	agent	queued	#288 Outlook zone + #289 mcas.ms snapshot	-	-	-
4	user	needs-user	Pick a stat design on the canvas	-	-	-
5	agent	running	C# phone listener, slice 4 of 6	-	-	-
6	agent	queued	Push C# listener branch, open draft PR	-	-	-
9	user	needs-user	Merge #273 (Dependabot)	-	-	-
10	agent	running	dg:arch stat options	-	-	-
11	agent	parked	Rebase the docs branch	-	-	-
12	agent	failed	Run the e2e suite	-	-	-
# Waiting on you: 3 items. Run /dg:walk stat to walk them.
```

## Expected: `dg stat log`

```text
09:45 ➕ 1 Reload dg-ai-extension
09:50 ➕ 2 Clean up 4 worktrees, close bundle 030
09:55 ➕ 3 #288 Outlook zone + #289 mcas.ms snapshot
10:00 ➕ 4 Pick a stat design on the canvas
10:05 ➕ 5 C# phone listener, slice 4 of 6
10:10 ➕ 6 Push C# listener branch, open draft PR
13:00 ➕ 7 dg:foreman stat options
13:10 ➕ 8 Publish canvas with 5 options
14:25 🔄 5 C# phone listener, slice 4 of 6
14:31 ✅ 7 dg:foreman stat options
14:40 ✅ 8 Publish canvas with 5 options
15:10 ➕ 9 Merge #273 (Dependabot)
16:21 ➕ 10 dg:arch stat options
16:22 ➕ 11 Rebase the docs branch
16:24 ⏸️ 11 Rebase the docs branch
16:26 ➕ 12 Run the e2e suite
16:28 ❌ 12 Run the e2e suite
```

`dg stat log` does not change `last_seen_at`.

## After the view

- The default view and `--plain` set `last_seen_at` to 16:30.
- A second default view at 16:31 with no new event prints no SINCE block. Its header says `you last looked 16:30`. Its footer line stays the same.

## Variant: one older session

Add a session `s-old` in the same repo that started before 09:45 and has 1 open blocking ask.
The default view of `s-sample` then has one more line after the Reply line:

```text
Older sessions in this repo: 1 open ask(s) you must act on · dg stat checklist --session s-old · close with dg stat answer <ask id> --session s-old
```

The text `<ask id>` prints as it is. `dg stat checklist --session s-old` ends its footer line with
`full day: dg stat log --session s-old`. After `dg stat answer <id> --session s-old` closes that ask,
the older line is gone.
