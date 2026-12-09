# Stat views and long rows

Detail for `/dg:stat` output. The main skill links here.

Example (`/dg:stat`, default view):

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

The same board, `--plain`:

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

The same session, `--long` (tab-separated):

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

The board shows one session only. The header names the repo, when the session started and when you last looked. Each block is left out when it has no row.

- YOU MUST and YOU CAN hold the items with an open ask. A blocking ask (`--blocking`) goes to YOU MUST, with its reply word, how long it has waited, and the open items that wait on it. Any other ask goes to YOU CAN.
- NEXT holds queued items in id order. `after` names the open items each one waits on.
- STUCK holds parked and failed items.
- RUNNING NOW holds running items (with their kind) and the running `dg bg` jobs of this session, oldest first.
- SINCE YOU LAST LOOKED holds the events newer than your last look, at most 10, with an `...and N earlier` line above them. `dg stat log` prints them all.
- A pinned item prints a star (`*` in `--plain`).
- The reply line lists the reply words of open asks, then the `dg stat log` hint. When an older session in the same repo has open blocking asks, one more line names the commands that show and close them.

`--long` keeps its 7 columns. ORDER is the item id that the verbs take. Done rows come first, oldest first; done rows past the newest 10 are hidden behind an `...and N earlier done` line. Open rows follow in id order. An open ask shows as `blocked-user` or `needs-user` with owner `user`. User rows never show an ETA, because the wait is on the user, not the agent.

## `--long` rows for session-only work

Append extra rows in the same 7 tab-separated fields the CLI prints (`ORDER OWNER STATUS WORK DETAIL PR/MR ETA`), ASCII only, no embedded tabs or newlines:

- `ORDER`: `-` (these rows have no id in the ledger).
- `OWNER`: `agent` for work the agent is driving, `user` for an externally gated row.
- `STATUS`: one of the words the CLI prints, plus `unknown` for a bg job whose state cannot be read.
- `DETAIL`: CI detail when a PR row has a pipeline (a failed pipeline reads `CI failed: verify:e2e`; a blocked one reads `at production:approve`), else `-`.
- `PR/MR`, `ETA`: the ETA ladder (`<5 min`, `~15 min`, `~30 min`, `~1 hr`, `>1 hr`, `unknown`); `-` when there is none.
