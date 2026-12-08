# Stat list upkeep, overwatch and piping

The main loop records its work in the session ledger as the work lands, so the board stays current. Every verb takes an item `<ref>`: the id the board shows (`7` or `#7`), or a case-insensitive part of the item text.

```sh
dg stat add "Phone feature to PR" --status running --eta "~1 hr"
dg stat add "Open the draft PR" --after 1
dg stat add "Reload the extension" --ask "Reload dg-ai-extension in chrome://extensions" --reply go --blocking
dg stat add "Review the canvas" --ask "Pick a design on the canvas" --reply picked
dg stat add "C# listener workflow" --kind workflow --ref wf_1234 --status running
dg stat ask 2 --ask "Approve the PR body" --reply ok --blocking
dg stat answer 3
dg stat status 1 parked
dg stat done 1
dg stat pin 4
```

- `--kind` is `task` (the default), `agent` or `workflow`. `--ref` holds the id of the agent, workflow or job the row tracks, so section 4 of the skill can find the row when that run finishes.
- `--after <ref>` names an item this one waits on; repeat it for more. The board prints it as `after` and as `unblocks`.
- `--ask <action> --reply <word>` puts an ask to the user on the item. `--blocking` puts it under YOU MUST; without it the ask goes under YOU CAN. A reply word can belong to only one open ask of the session. `dg stat answer <ref>` clears the ask after the user acted.
- `--eta` accepts only `<5 min`, `~15 min`, `~30 min`, `~1 hr`, `>1 hr` and `unknown`. Any other value fails with an error that lists these buckets.
- `dg stat status <ref> <name>` takes `queued`, `running`, `parked`, `failed` or `done`. A status other than `done` reopens a done item at its id.
- `dg stat pin <ref>` stars an item. Run it only on the user's word. `dg stat unpin <ref>` removes the star.
- `dg stat done <id> --session <id>` and `dg stat answer <id> --session <id>` close an item or an ask of another session, such as one the footer line names.
- The flags and verbs of the old checklist still work for one more release.
- Rows older than 30 days go away through the daily-prune hook: a session idle for 30 days is deleted whole. `dg stat prune --dry-run` shows the counts and deletes nothing.

## `--overwatch`

An exception to read-only: it publishes this session's work to the live overwatch board on the daemon's /board page.

1. Load the `/dg:overwatch` skill and follow it. It owns the session start, the lane publish commands and the board open step. Publish one lane per board item and per session-only row, with its task, stage, MR, ETA and next step.
2. Open or focus the board tab as `/dg:overwatch` describes.
3. Republish the phone snapshot as `/dg:overwatch` describes (throttled, same artifact url).

If the overwatch agent binary is missing or the daemon is down, say so in one line and fall back to the plain checklist.

## Piping `--long`

Its output is POSIX: tab-separated fields, one header line, ASCII only, no embedded tabs or newlines, and `#`-prefixed note lines a pipeline can skip.

The section 4 cleanup summary and the section 5 reap and stop lines are `#`-prefixed lines on `--long` too, so the same filter skips them.

Rows print done items first, then open items in id order, so no sort step is needed.

The WORK column:

```sh
dg stat checklist -l | awk -F '\t' '!/^#/ && NR>1 {print $4}'
```

The STATUS column, header included:

```sh
dg stat checklist -l | cut -f3
```
