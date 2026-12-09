# The stat ledger is one SQLite file per user

Status: Accepted
Date: 2026-12-08
Topic: Skills

This record builds on [ADR 0003](0003-storage-by-writer.md) (storage by writer) and
[ADR 0058](0058-dg-moves-to-c-nativeaot-in-stages.md) (the staged C# port). Plan:
`.agents/spec/032_stat_session_ledger/plan.md`.

## Context

- `dg stat` kept one `checklist.md` per repository. Every agent session in a repo, and every linked worktree, shared it,
  so one session saw the work of all the others and nothing was scoped to the session that asked.
- The file had no ids, no times and no owner field. "Waits on you" was a status, so an item could not run and wait on
  the user at the same time, and numbers moved whenever an item was marked done.
- The person wanted a timeline of what happened, a clear split between what they must do and what they can do, and a
  board that shows only the current session's work.

## Decision

- The stat ledger is one SQLite database per user at `<state>/stat/stat.db` (mode 0600), opened through the shared
  `@dg/common/node` helpers (WAL, busy timeout, immediate transactions). It is the first SQLite store that the skills
  CLI owns. Tables: `sessions`, `items`, `deps` and an append-only `events` table.
- The ledger is keyed by a session key: the first non-empty of `DG_STAT_SESSION_ID`, `CLAUDE_CODE_SESSION_ID`,
  `CLAUDE_SESSION_ID` and `CODEX_THREAD_ID`, sanitized to letters, digits, `_` and `-`. `dg bg` and `dg proxy` pass
  the outer session to their children as `DG_STAT_SESSION_ID`, so a worker's `dg stat` calls land on the list of the
  session that started it. With no key, a write exits 0 and writes nothing.
- Each item has a stable per-session id that is never reused. "Waits on you" is an ask on the item (action, reply
  word, blocking or not), not a status. The CLI stamps every time; the agent supplies none.
- The default view is the session board: YOU MUST, YOU CAN, NEXT, STUCK, RUNNING NOW and SINCE YOU LAST LOOKED. The
  default view and `--plain` record when the person last looked; `--json` and `--long` never write.
- A footer line counts the open blocking asks of older sessions in the same repo, and `done` and `answer` take
  `--session <id>` to close them, so an ask left by a closed session is not lost.
- Schema steps are additive only. An older dg that meets a newer database prints one line naming `dg upgrade`, exits
  0 and changes no row. A newer dg migrates an older database on first open.
- The daily-prune hook runs `dg stat prune`: a session idle for 30 days is deleted whole, and done items and events
  older than 30 days are deleted in the sessions that stay. Both TTL pruners (TypeScript and C#) skip
  `stat/stat.db*`, so a stale file time never deletes the live ledger or splits it from its WAL.
- `checklist.md` is retired: the first write renames it in place, imports nothing and deletes `checklist.bak*`. The
  old flags and verbs stay as aliases for one release.

## Consequences

- One session's board shows only its own work, and a timeline and per-session ids come at no cost to the agent.
- One file now holds every session of every repo. A bad schema step affects all of them at once, which is why steps
  are additive only. A view across sessions or repos later is one query.
- `/dg:stat` writes the last-looked mark and closes finished agent rows, so it is no longer strictly read-only.
- Sanitized session ids can collide (`a b` and `a/b` both become `a_b`) and have no length cap, as hook session ids
  do today.
- `/clear` or a new terminal starts a new session. The older-sessions footer line is the safety net.
- The C# port of `dg stat` (stage 3a) needs SQLite parity with `stat.db`: one schema version for both runtimes and a
  parity fixture that runs both on one database file.

## Diagram

```mermaid
flowchart LR
  agent[agent session] -->|DG_STAT_SESSION_ID or harness id| stat[dg stat verbs]
  bg[dg bg / dg proxy child] -->|DG_STAT_SESSION_ID| stat
  stat --> db[(stat.db: sessions, items, deps, events)]
  db --> board[board F view]
  prune[daily-prune hook] -->|dg stat prune, 30 days| db
```

## Other options

- Keep `checklist.md` and add inline tokens for ids and times: every token costs a parser change, and the file
  cannot scope to a session without one file per session.
- One JSON file per session: simple to delete, but a view across sessions later would read many files.
- A JSONL event log as the only truth: the richest history, but the hardest format to change later, and the plan
  view would need a fold on every read.
- One database per repository: a view across repos would open many files.
