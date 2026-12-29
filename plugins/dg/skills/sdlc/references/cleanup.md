# Step 9 — Cleanup (required)

This step is the only owner of the cleanup after a run. `/dg:sdlc`, `/dg:spec`, `/dg:land` and `/dg:address` all use it. The run stays open until this step reports `done`, or `kept` with the person's decision.

Required means that the step always runs. It does not mean that it deletes without asking. 9.1 finds the state first, and only then asks. Run the step in the main loop. A subagent or a `--bg` run reports it as `waiting`.

## The cleanup record

Step 8h writes one record for each PR/MR, at `$(dg stash -s sdlc cleanup-<number>.json)`. It is outside the repo, so it never makes a checkout dirty. All worktrees of the repo see the same file. When the file is there with another `pr_url` and `result` `waiting`, do not overwrite it: a fork or a new remote can use the same number again. Name both PRs/MRs, and ask to finish the older cleanup first.

```json
{
  "pr_url": "<url>",
  "branch": "<head branch>",
  "branch_created": true,
  "checkout": "<absolute path of the worktree, or of the repo in -T mode>",
  "origin_repo": "<absolute path of the main checkout>",
  "worktree": true,
  "spec": "<SPEC_PATH>",
  "scratch": "<SCRATCH_PATH>",
  "stat": { "session": "<session id>", "id": 7 },
  "processes": [{ "what": "<dev server>", "pid": 123, "started": "<ps lstart>", "task": "<job id>", "browser": "<pw session name>" }],
  "source": "run",
  "auto_cleanup": false,
  "result": "waiting"
}
```

`worktree` is `false` in `-T` mode. `branch_created` is `true` only when the last `branch_created:` line of the scratchpad, which step 1 of every run writes, is `branch_created: true <branch>` with this branch. In every other case it is `false`. In `-T` mode a run can use a branch that was there before. A record with `result` `done` or `kept` means that this step ran before: stop, and do not ask again. The record stays until the 30-day state TTL. After that, a kept worktree gets the question once more, as a reminder. A run with nothing left gets no question. With no record, as for a run from an older dg, take the values from the `worktree:` block of the run's spec and write the record from them first, with `branch_created` `false` and `source` `spec`. Accept its `origin_repo` only when `git rev-parse --path-format=absolute --git-common-dir` gives the same path there and in the repo you started from, because an old spec can name another clone. So a decision to keep also holds for such a run. A spec in the repo does not prove that this run owns the paths in it. So for each record with `source` `spec`, also in a later try, show the worktree path and the branch, and always ask: `auto_cleanup` is `false` in it. With neither, there is nothing to clean: say so and stop.

Below, `BRANCH`, `CHECKOUT` and `ORIGIN` are the values of the record.

## 9.1 — Is the change final?

Run `dg vcs-provider view-pr <number>` from `ORIGIN`. Its `url` must be equal to `pr_url` of the record, and its `headRefName` to `BRANCH`. The file name holds only the number, and another repo or fork can have the same number. When one differs, remove nothing and report it.

| State | Do |
|---|---|
| `merged` is true | Ask once: `PR/MR <number> is merged. Remove its worktree, branch and run files?` Options: Remove (Recommended), Keep. Only a yes to the cleanup of this run counts. A yes to the merge is not one. Such a yes given earlier in this session, or `auto_cleanup` `true` in a record with `source` `run`, takes the place of the question. Then go to 9.2. |
| Open, approved or not | Remove nothing: the branch is still needed. Report `waiting`. |
| Closed, not merged | The branch can hold the only copy of the work. Ask: keep it, or remove it. Name in the question what goes: the worktree, the local branch, and the spec and scratchpad with their notes. A yes covers these, after the checks of 9.2. |
| The command fails | Remove nothing. Report the error and `waiting`. |

When the checkout, the local branch and the run files are all gone already, skip the first question. Still do 9.3 for jobs that run, and look at the remote branch as in 9.4. Report `done` only after both.

On Keep, go to 9.6 and remove nothing.

## 9.2 — Is anything not in the PR/MR?

Check what is still there. A part that is already gone needs no check, so a run that stopped halfway can go on.

- **Other open PRs/MRs**: `dg vcs-provider list-prs --head "$BRANCH"` shows no other open one. If it does, that one still needs the worktree and the branch: report `waiting`.
- **The checkout**, when `git -C "$ORIGIN" worktree list --porcelain` still lists `worktree <CHECKOUT>`: the same block has `branch refs/heads/<BRANCH>`; `git -C "$CHECKOUT" rev-parse --path-format=absolute --git-common-dir` gives the same path as in `ORIGIN`, because the list can be old and the directory can hold another clone now; and `git -C "$CHECKOUT" status --porcelain --untracked-files=all` prints nothing. In `-T` mode, a checkout that 9.4 already moved to the default branch, or detached from `BRANCH`, also passes.
- **Hidden changes**, while `CHECKOUT` is still listed: git status shows no change in a tracked file with an `assume-unchanged` or `skip-worktree` flag. `git -C "$CHECKOUT" ls-files -v` marks these files with a lowercase letter or `S`. For each one that exists on disk, `git -C "$CHECKOUT" hash-object --path=<file> <file>` must be equal to `git -C "$CHECKOUT" rev-parse "HEAD:<file>"`, and its executable bit must match the mode that `ls-files -s` gives (`100755` or `100644`). When one differs, the file has work that is only here. A file with a lowercase letter that is not on disk is a hidden deletion: name it and ask. A missing file with `S` is a normal sparse checkout.
- **Ignored files**, only when `worktree` is `true` and `CHECKOUT` is still listed: the removal also deletes them, and the status above does not show them. List each file with `git -C "$CHECKOUT" ls-files --others --ignored --exclude-standard`, because `git status --ignored` shows only the folder. Installed packages (`node_modules/`, `.venv/`) are safe. Build output is safe after you read its file names: a file in it that no build makes, such as a key or an env file, is not. An env file is safe when `cmp` finds it equal to the same file in `ORIGIN`, and `realpath` of that file is not inside `CHECKOUT`. A link back into the worktree is not a copy. Name every other file and ask: copy it to `ORIGIN` under a new name (`<file>.from-<slug>`, never over a file that exists, and only when `git -C "$ORIGIN" check-ignore -q <new path>` passes, so that no later `git add` takes a secret; otherwise ask for a place outside the repo), delete it, or keep the worktree. Show only paths, never the contents, because env files hold secrets.
- **The local branch**, when `git -C "$ORIGIN" rev-parse --verify "refs/heads/$BRANCH"` finds it: its commit is equal to `headSha` from 9.1. A squash merge leaves no trace of the local commits, so this is the proof that the PR/MR has all of them.

If one fails, remove nothing. Show the mismatch, the files, or `git log --oneline <headSha>..<BRANCH>`, and ask what to do. Never force a removal without the person's yes.

## 9.3 — Stop the run's processes

When another record with the same `spec` has `result` `waiting` or `kept`, its PR/MR or its kept checkout can still use these processes. Then stop only the ones whose directory is `CHECKOUT`, and leave the others for the last PR/MR. The last one must also take the processes from the `done` records with the same `spec`, with the same proof for each, because an earlier cleanup can have left them. When only `kept` records are left, name the others and ask before you stop them.

Stop only what this run started: dev servers, watchers, containers and browser sessions. For a background job that still runs, ask before you cancel it, also with `auto_cleanup`. Take them from `processes` in the record: a task id, or a process id together with its start time (`ps -o lstart= -p <pid>`). A process id alone is not enough in a later session, because the system can give it to another program. When you cannot prove that a process belongs to the run, leave it and name it in the report. Never stop a process by a name pattern, because it can belong to another session.

- Close a browser session only when its name is in `processes`: use the close verb of `dg pw` with `-s=<name>`, from `CHECKOUT`, while it still exists. Close it only when the run started it and its page is still one that the run opened, because another run can use the same name later. Name any other open session in the report.
- When `CHECKOUT` is gone, a command that must run in it has nothing left to do.
- `dg bg prune --cwd "$CHECKOUT" --session <stat.session>` drops the records of the finished jobs of this run and lists the ones that still run. Do it only when `worktree` is `true` and the record has a session. In `-T` mode, other jobs share the directory, and old records expire without help.

## 9.4 — Remove the worktree and the branch

When `worktree` is `true`, first move every working directory out of it. A process can write a file while it stops, so do the checkout, hidden-change and ignored-file checks of 9.2 again now. When a process or a job that still runs has its directory in `CHECKOUT`, remove nothing: name it and report `waiting`. In `-T` mode the checkout stays, so an idle shell in it is no reason to wait, and neither is this session. Only a job, a server or another agent that works there is, because the branch switch changes its files. **First, whose are they?** When `branch_created` is not `true`, the branch, and the checkout that has it, can be older than the run. Then steps 1 to 3 need a yes that names the worktree path and the branch. `auto_cleanup` does not cover it. Without that yes, leave the checkout on its branch, skip steps 1 to 3 and report them as `kept`.

Then do these in order, from `ORIGIN` unless a step names another directory. Stop at the first command that fails, and report what is left.

1. **Worktree**, only when `worktree` is `true` and `CHECKOUT` is still listed: `git worktree remove "$CHECKOUT"`. Use the path. `dg worktree remove` finds its target by branch name and also deletes the branch, so it can remove a thing that 9.2 did not check.
2. **Checkout in `-T` mode**, only when `git -C "$ORIGIN" worktree list --porcelain` still lists `CHECKOUT` on `BRANCH`. A path that is not in the list can belong to another repo now: do not touch it. Run these in `CHECKOUT`, which can be a linked worktree and not `ORIGIN`: `git fetch origin`, `git switch --no-overwrite-ignore <default>`, then `git merge --ff-only --no-overwrite-ignore origin/<default>`. The option matters: without it, git replaces an ignored local file with no question when `<default>` tracks the same path. The fast-forward is a help for the next task and not a part of the cleanup: when only that command fails, go on, and put the error of git in the report. The cause can be local commits on `<default>`, or an ignored local file that `origin/<default>` now tracks. Never reset it. When another worktree has `<default>` checked out, leave that one alone and run `git switch --no-overwrite-ignore --detach origin/<default>` in place of the last two.
3. **Local branch**, only when it is still there. Go through these in order:
   - A worktree still has it checked out, `CHECKOUT` included: stop with `waiting` and name that worktree, unless the person says to keep the branch.
   - A paused rebase owns it: a `head-name` file in `rebase-merge/` or `rebase-apply/`, in the common git directory or in one of its `worktrees/*/`, holds `refs/heads/<BRANCH>`. Stop with `waiting`. The worktree list does not show this.
   - Otherwise run `git update-ref -d "refs/heads/$BRANCH" <headSha>`. It compares and deletes in one step, so a commit made after 9.2 is safe. `git branch -D` does not compare. Then run `git config --remove-section "branch.$BRANCH"`, and ignore the error that there is no such section.
4. **Remote branch**. `/dg:land` normally deletes it as a part of the merge that the person approved, but that delete can fail. So always look: when `git ls-remote --heads origin "refs/heads/$BRANCH"` prints a line: compare its commit with `headSha`. When they differ, someone pushed to it after the merge or used the name again: keep it and say so. Also keep it while an open PR/MR uses it as its head or its base (`dg vcs-provider list-prs --head "$BRANCH"` and `--base "$BRANCH"`). Otherwise ask, and on a yes run `git push --force-with-lease="refs/heads/$BRANCH:<headSha>" origin ":refs/heads/$BRANCH"`. The lease refuses the delete when the branch moved in between.

Do not touch other worktrees or branches. `/dg:cls` is the command for a wider sweep.

## 9.5 — Remove the run files

- Delete the temporary files that this run wrote outside the worktree, by full path.
- Another record with the same `spec` and `result` `waiting` or `kept` means that a second PR/MR of the run still needs these files. A slice of the spec that is not built yet means the same, because its PR/MR has no record yet. Then keep the spec and the scratchpad. The cleanup of the last PR/MR removes them.
- A newer run with the same slug uses the same paths. When the spec or the scratchpad is newer than the record, or the record has `source` `spec`, show both paths and ask before you delete them.
- Otherwise delete the scratchpad. For a bare `/dg:sdlc` run, also delete the ephemeral spec. A `/dg:spec` bundle under `.agents/spec/` stays: it is the durable record. Do not edit it here: `ORIGIN` can be on another branch, and the cleanup record already holds the result.

## 9.6 — Check and report

For each thing that you removed, check that it is gone: the path in `git worktree list`, the branch in `git branch --list "$BRANCH"`, the remote branch in `git ls-remote`, each deleted file, and each process. A thing that the person kept goes on the `kept` line and needs no check. When something is still there, report `waiting`, name it, and leave the record and the checklist item as they are.

Only for `done` and `kept`, close the record:

- Run `dg stat done --session <stat.session> <stat.id>`. Without a recorded session, skip this.
- Set `result` in the record to `done` or `kept`.

Print:

```text
cleanup: <done|waiting|kept>
  PR/MR      <number> <merged|open|closed>
  removed    <worktree, branch, run files, processes, or nothing>
  kept       <item and reason, or nothing>
```

> **GATE:** `done`, or `kept` with the person's decision. `waiting` leaves the run open.
