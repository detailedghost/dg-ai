# Stat report, edge cases and cleanup rules

## 2. Report

Print the view the caller asked for, as the CLI renders it. With no flag this is `dg stat checklist`; `--plain` adds `-p`; `--long` adds `-l`.

The CLI already builds the board from this session's ledger: the asks, the plan, the stuck and running items, and what changed since you last looked. Two things are still judgment, left to the main loop:

- **Asks.** When YOU MUST or YOU CAN has a row, offer to hand those asks to `/dg:walk stat`. Ask once. Do not start the walk without a yes.
- **Session-only work not yet on the list.** Prefer adding it first (see "Keeping the list current" in SKILL.md), so the board already reflects it. If you do not, append a short, plain trailer after the CLI's own output: `Also running, not on the list:` followed by one line per item. Do this for the default and `--plain` views; for `--long`, append the same items as additional rows (see views.md) instead.

For session-only work on `--long`, append rows in the CLI's 7 tab-separated fields. Row rules: [references/views.md](views.md).

## 3. Edge cases

| Case | Behavior |
|---|---|
| No session id | The views print `stat: no session id; nothing to show` on stderr. A `{"kind":"no-session"}` answer from `dg stat done` or another write verb means skip the write; nothing was recorded |
| Nothing in flight | `stat checklist` already prints one line naming how to add an item; relay it as-is |
| Older sessions with open asks | The footer line counts the open blocking asks of older sessions in this repo. `dg stat checklist --session <id>` shows them; `dg stat answer <ask id> --session <id>` (or `dg stat done`) closes one |
| A view with `--session <id>` | It moves the last-looked mark of that session, not of this one |
| Branch has no PR yet | PR/MR cell `—` (or `-` on `--long`), not an error |
| No git repo, or provider unauthenticated | Skip the PR lookup, cell `—`/`-`, still report the rest. Never hard-fail |
| Job finished (`done`, failed, timed out, `canceled`) | List it once (as a session-only row) with its terminal state so the user learns it landed, then clean it up (section 4) |
| Job `unknown` | `STATUS` `unknown`, `DETAIL`/`Also running` line carries its `logFile` |
| Parked worktree | `STATUS` `parked`, no ETA |
| stat.db written by a newer dg | Every verb prints one line naming `dg upgrade` and changes nothing; relay it |

## Cleanup rules

- Clean only rows that show a terminal state. Treat an `unknown` job as unfinished: leave it, and skip `dg bg prune` while this tree has one, because prune would delete the log the user needs to read. Prune also removes the session record that `dg bg update` needs to resume a finished job, so skip it when the user may resume one.
- Subagents cannot call `TaskStop`. Only the main loop does. A subagent reports the finished tasks and stops there.
- After the main loop stops a finished agent or workflow, it runs `dg stat done <id>` for the ledger row whose `ref` matches that run.
- Report what was cleaned in one line under the board. Default and `--plain` print
  `Cleaned: 3 finished jobs (2 bg records, 1 task stopped). Left running: 1.` On `--long`,
  prefix that sentence with `# ` so `awk -F '\t' '!/^#/'` skips it:
  `# Cleaned: 3 finished jobs (2 bg records, 1 task stopped). Left running: 1.`
  Print nothing when nothing finished.
