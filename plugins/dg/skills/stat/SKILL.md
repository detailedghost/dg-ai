---
name: stat
description: 'Report this session''s work as a board: asks, plan, changes. Stops finished jobs and stuck loops: "/dg:stat", "what''s in flight", "where are we at", "show the checklist".'
---

# /dg:stat: What's In Flight

A glance at this session's work as one board. **Read-only, with these exceptions:** it records when you last looked, marks finished agent rows done and cleans up FINISHED background jobs (section 4), reaps leftover agent processes, and stops clearly stuck work (section 5). Never edit, commit, push, or resume anything, and **never stop a running job that makes progress**. If reading cannot answer something, report the gap instead of acting.

First run: the block installs the CLI when it is missing. It prints an upgrade hint when the CLI is too old. Each Bash call works alone:

```bash
dg stat prune --dry-run >/dev/null 2>&1 ||
  "${DG_HOME:-$HOME/.local}/bin/dg" stat prune --dry-run >/dev/null 2>&1 ||
  { { dg --version >/dev/null 2>&1 || "${DG_HOME:-$HOME/.local}/bin/dg" --version >/dev/null 2>&1; } && echo "run dg upgrade"; } ||
  curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh -s -- --cli-only
```

Call `dg` in every later step. If `dg` alone does not answer, also after the bootstrap, call `${DG_HOME:-$HOME/.local}/bin/dg` instead. If the block prints "run dg upgrade", run `dg upgrade`, then run the step again.

If a step fails, run dg doctor bg stat vcs-provider worktree.

## Usage

**Usage:** `/dg:stat [-l|--long] [-p|--plain] [--overwatch]`

## Flags

| Flag | Short | Effect | Default |
|---|---|---|---|
| `--long` | `-l` | Print a POSIX tab-separated table | off (board) |
| `--plain` | `-p` | Print the board in ASCII | off (emoji board) |
| `--overwatch` | none | Publish the lanes to the overwatch board on the daemon /board page | off (terminal board) |

Sections 4 and 5 have no flag. They run on every `/dg:stat`.

## The board

The default view prints these blocks in order, and leaves out an empty one:

- **YOU MUST**: blocking asks. Each names the action, the reply word, the wait, and what it unblocks.
- **YOU CAN**: optional asks. Nothing waits on them.
- **NEXT**: the agent's plan, queued items in id order, with the items each waits on.
- **STUCK**: parked and failed items.
- **RUNNING NOW**: this session's running items and `dg bg` jobs.
- **SINCE YOU LAST LOOKED**: events newer than your last look, then the reply line.

`dg stat log` prints every event of the session and does not move the last-looked mark. Samples and `--long` rows: [references/views.md](references/views.md).

## 1. Gather: one Bash call, filtered in the shell

Filters run in the shell, so only the small result enters context. Never echo this raw output to the user. Each call fails soft: a missing CLI, no repo, or no provider auth gives `[]`, never an error.

```sh
b=$(git branch --show-current 2>/dev/null)
echo "BRANCH=${b:-none}"
prs=
if [ -n "$b" ]; then
  prs=$(dg vcs-provider list-prs --head "$b" 2>/dev/null | jq -c '[.[]|{number,state,title}]' 2>/dev/null)
fi
echo "PRS=${prs:-[]}"
jobs=$(dg bg list --cwd "$PWD" 2>/dev/null | jq -c '[.jobs[]|{id,state,exitCode,logFile,cmd:.command[0:60]}]' 2>/dev/null)
echo "JOBS=${jobs:-[]}"
echo "WORKTREES=$(dg worktree list --porcelain 2>/dev/null | tr '\n' ' ')"
checklist=$(dg stat checklist --json 2>/dev/null)
echo "CHECKLIST=${checklist:-null}"
```

`dg bg list` is machine-wide; `--cwd "$PWD"` limits it to this directory or a path inside it, never a sibling like `/repo-other`. PR lookup goes through `dg vcs-provider`, never `gh` or `glab`. The list belongs to this session, keyed by its session id, not to the repo; other sessions never show in it.

A subagent reads the list only with `dg stat checklist --json`, because the default view and `--plain` move the last-looked mark.

Then add what only you know: your foreground task, its progress, and subagent or background work not yet on the list.

## 2. Report

Print the view the caller asked for, as the CLI renders it: `dg stat checklist`, with `-p` for `--plain` and `-l` for `--long`. Two judgment calls stay with the main loop:

- **Asks.** When YOU MUST or YOU CAN has a row, offer once to hand them to `/dg:walk stat`. Do not start the walk without a yes.
- **Session-only work.** Prefer adding it first. Otherwise append `Also running, not on the list:` with one line per item (extra rows on `--long`).

Edge cases (no session, no PR, no repo, finished or `unknown` job, older sessions) in [references/report.md](references/report.md).

## 4. Clean up finished jobs

After the report, stop finished background work and drop its records. A job is finished when it has completed, failed, timed out, or been canceled. A `running` job is never touched.

- `dg bg` job in `done` or `canceled`: run `dg bg prune --cwd "$PWD"` once. Skip it while this tree has an `unknown` job or when the user may resume a finished job.
- Claude Code background Agent or Bash shell that finished: the main loop calls `TaskStop` once per finished task. Subagents cannot call `TaskStop`; they report and stop.
- Workflow: report it; stop nothing.
- After it stops a finished agent or workflow, run `dg stat done <id>` for its row: the row of kind `agent` or `workflow` whose `ref` matches, from `dg stat checklist --json`.

Report it in one line under the board (`# `-prefixed on `--long`, so `awk -F '\t' '!/^#/'` skips it). Print nothing when nothing finished. Default and `--plain`:
`Cleaned: 3 finished jobs (2 bg records, 1 task stopped). Left running: 1.`
On `--long`:
`# Cleaned: 3 finished jobs (2 bg records, 1 task stopped). Left running: 1.`

Full rules: [references/report.md](references/report.md).

## 5. Reap leftover processes and stuck loops

After section 4, the main loop does these steps on every `/dg:stat`. A running job or process that makes progress is never touched.

1. Run `dg stat reap` (not `--dry-run`) once, from the repo. It stops only allowlisted orphan agent tooling and processes of deleted worktrees of this repo. It never touches running `dg bg` jobs, service units, the installed dg daemon, the phone listener, agent sessions, editors, interactive shells, other users' processes, or a dev daemon from a live worktree (stop that only on request: `dg stat reap --pid <pid>`).
2. Print its last line under the board (add `# ` on `--long`): `Reaped: 2 processes (1 gh-watch, 1 codex). Skipped: 3.` Relay it as is. Report listed zombies with their parent. If the command fails, report the error in one line and continue.
3. Handle stuck loops: `pgrep -f` wait loops, long pipes, stalled `dg bg` jobs (`dg stat loops --cwd "$PWD"`), silent background Agents, and cron jobs with no effect. Stop only what is clearly stuck.
4. Subagents cannot call `TaskStop` or `CronDelete`; they report and stop.
5. Report what step 3 stopped in one line (`# `-prefixed on `--long`), for example `Stopped: 1 stuck bg job, 1 Agent, 1 cron job.` Print nothing when nothing stopped.

The full allowlist, the exact stuck-loop rules, and the offer to stop loops of other sessions: [references/reap.md](references/reap.md). Read it before you stop anything.

## Keeping the list current

The main loop records work as it lands: `dg stat add "<text>"` for new work, `dg stat ask <id>` when the user must or can act, `dg stat answer <id>` once they did, and `dg stat done <id>` when it is finished. Run `dg stat pin <id>` only when the user says so. Flags, recipes, the 30-day reap, the `--overwatch` publish flow and `--long` piping: [references/maintain.md](references/maintain.md). With `--overwatch`, load `/dg:overwatch`, publish one lane per item, and fall back to the plain board in one line when the board is unavailable.
