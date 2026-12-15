<!-- markdownlint-disable MD013 MD041 MD060 -->

# /dg:land on GitLab

Read [workflow.md](workflow.md) first. For a GitLab merge request (MR), this file replaces its GitHub commands. Each step here has the same number as in workflow.md. A step that is not here runs as workflow.md says. There, read `#<n>` as `!<n>`, "PR" as "MR", `headRefName` as the source branch, and `baseRefName` as the target branch.

Run every `dg vcs-provider` command in `<checkout>`. The provider finds the project from the remote of the checkout. Before step 1.4 finds the checkout, run them in the current directory.

## Step 1 — Resolve the MR

IN: the arguments. OUT: `n`, `url`, `baseRefName`, `headRefName`, `sha`, `checkout`, `diffBase`, `method`, `squashFlag`.

1. Find `<n>`. A URL gives the number after `/merge_requests/`. First run `dg vcs-provider detect`. When its `url` is not the part of the given URL before `/-/merge_requests/`, stop with `land: other-repo: !<n> is in <project>, run land from a checkout of it.` Otherwise the provider reads the number in another project. With no argument, run `dg vcs-provider list-prs --head "$(git branch --show-current)"` and keep the `OPEN` row. With none, stop with `land: no-mr: open an MR for this branch first.`
2. `dg vcs-provider merge-state <n>`. It prints `state`, `draft`, `fork`, `headRefName`, `baseRefName`, `headSha`, `autoMerge`, `squashOnMerge`, `detailedMergeStatus`, `approvals` and `project`.
   - `state` is not `OPEN` → stop with `land: not-open`.
   - `draft` is true → stop with `land: draft: mark !<n> ready first (glab mr update <n> --ready).`
   - `fork` is true → stop with `land: fork: !<n> comes from a fork; land pushes fixes to its branch, so land it by hand.`
3. **Stacked check.** `dg vcs-provider list-prs --head <baseRefName>`. Keep rows with `state` `OPEN`. Any row → stop with `land: stacked: !<n> sits on !<parent>. Merge !<parent> first, or use /dg:chain.`
4. **Checkout.** Find it as in workflow.md step 1.4. Then:
   - Run `dg vcs-provider detect` in the checkout. When its `url` is not the part of the MR `url` before `/-/merge_requests/`, stop with `land: other-repo: !<n> is in <project>, the checkout is in <other>.`
   - `git -C <checkout> status --porcelain` prints anything → stop with `land: dirty: commit or stash the changes in <checkout> first.`
5. Fetch and compare the heads as in workflow.md step 1.5, with `headSha` in place of `headRefOid`. Local behind or different → stop with `land: head-mismatch: pull or push <headRefName> first.` Local ahead → push only after step 1.7.
6. `diffBase` as in workflow.md step 1.6.
7. **Nothing that merges by itself.** Use the output of step 1.2. Do this before any fix, push or CI wait.
   - `autoMerge` is true → stop with `land: auto-merge-on: cancel auto-merge on !<n> first.`
   - `inMergeTrain` is true → stop with `land: merge-train: !<n> waits on a merge train; landing it alone would race the train. Let the train merge it, or take it off the train first.`
   - Both false and local was ahead in step 1.5 → `git push` now.

   Merge trains on the project do not stop the run. Land never adds an MR to a train. Its merge in step 5.8 skips the train, as "Merge immediately" does. A project that does not allow that refuses the merge, and land stops with `land: merge-refused`.
8. **Merge method.** GitLab sets the merge method for the project, not for each merge. The MR can only choose to squash. Map the flags with `project.squashOption` and `project.mergeMethod`:

   | Flag | Allowed when | `squashFlag` | Result |
   |---|---|---|---|
   | `--squash` | `squashOption` is not `never` | `--squash` | One squash commit, then the project merge method. |
   | `--merge` | `squashOption` is not `always` | `--no-squash` | The project merge method: a merge commit (`merge`), a merge commit on a rebased branch (`rebase_merge`), or a fast-forward (`ff`). |
   | `--rebase` | `mergeMethod` is `ff` and `squashOption` is not `always` | `--no-squash` | The commits go onto the target branch with no merge commit, as a GitHub rebase merge does. |
   | none | always | empty | GitLab uses the squash setting of the MR, inside the project rule. `method` is `squash` when `squashOnMerge` is true, else the `mergeMethod` value. |

   A flag that is not allowed → stop with `land: method-not-allowed` and name the allowed flags.

GATE: GitLab, open, not draft, not a fork, not stacked, no auto-merge, not on a merge train, a clean checkout of the same project on the MR head, local and remote heads equal.

## Step 3 — CI, and the CI-fix loop

1. Read `headSha` from `dg vcs-provider view-pr <n>` up to 6 times, 10 seconds apart, until it equals `sha`. Still different → stop with `land: head-moved: the MR head is not <sha>. Pull, then re-run.`
2. Wait for the pipeline at `sha`. Run this as a background job and wait on its exit (see the `/dg:bg` wait rule):

   ```sh
   dg vcs-provider pipeline-status <n> --sha <sha> --wait <waitTimeout>
   ```

   It polls every 30 seconds while the pipeline is pending. It reads a pipeline at `sha` on the MR head ref or the source branch. It also reads a merged results pipeline when its merge commit has `<sha>` as a parent, and uses the newer of the two.

   | Exit and `state` | Meaning | Next |
   |---|---|---|
   | `0`, `pass` | The pipeline passed. | `ci = pass`, step 3.4 of workflow.md. |
   | `0`, `fail` | The pipeline failed. | Step 3.3. |
   | `0`, `none` | No pipeline at `sha` yet, or the project has no CI. | Wait 60 seconds, run it once more. Still `none` → `ci = none`, step 3.4 of workflow.md. |
   | `0`, `head-moved` | Someone pushed. | Stop with `land: head-moved`. |
   | `0`, `merged-results` | Only merged results or merge-train pipelines exist, and no merge commit has `<sha>` as a parent. | Stop with `land: merged-results: no pipeline tests <sha>. Run the MR pipeline again, then re-run /dg:land.` |
   | `0`, `stopped` | The pipeline was canceled, skipped, or waits for a manual job. | Stop with `land: ci-stopped:` and show `status` and `url`. `/dg:address` cannot fix it. |
   | `124` | The wait timed out. | Stop with `land: ci-timeout`. Re-run `/dg:land` later. |
   | other | The command failed. | Stop with `land: ci-wait-failed` and show the error. Never send a tool error to `/dg:address`. |

3. **Fix the failed jobs.** Do workflow.md step 3.3 as written. `dg address gather-ci-failures <n>` reads the failed jobs of the same pipeline that `pipeline-status` read. An empty list → stop with `land: ci-wait-failed`.
4. Steps 3.4 and 3.5 as in workflow.md.

## Step 4 — Merge state

`dg vcs-provider merge-state <n>`. When `headSha` is not `sha`, stop with `land: head-moved` and re-run.

First check the approvals. When `approvals.left` is more than 0, stop with `land: needs-approval: !<n> needs <left> more approval(s). Ask a reviewer.` Land never approves an MR. When `approvals` is null, the instance has no approvals endpoint: rely on `detailedMergeStatus` below.

Then read `detailedMergeStatus`:

| `detailedMergeStatus` | Next |
|---|---|
| `mergeable` | Step 5. |
| `checking`, `unchecked`, `preparing`, `approvals_syncing` | GitLab still computes it. Read again after 10 seconds, up to 3 times. Still one of these → stop with `land: blocked:` and the value. |
| `need_rebase`, `conflict` (or `hasConflicts` is true) | Stop with `land: needs-catchup: run /dg:catchup, then /dg:land again.` Do not rebase or resolve here. |
| `not_approved` | Stop with `land: needs-approval:` as above. |
| `discussions_not_resolved` | Stop with `land: blocked: unresolved threads. Run /dg:address, then /dg:land again.` |
| `ci_must_pass`, `ci_still_running`, `status_checks_must_pass` | Stop with `land: unstable` and name the value. |
| `draft_status` | Stop with `land: draft`. |
| `not_open` | Stop with `land: not-open`. |
| any other value | Stop with `land: blocked:` and the value. This includes `requested_changes`, `merge_request_blocked`, and a value land does not know. |

GATE: `mergeable`, no approvals left, and `headSha` still equals `sha`.

## Step 5 — Ready for your review, then the merge gate

Nothing merges later by itself. Never use `glab mr merge`: it turns on auto-merge while a pipeline runs. Never ask for auto-merge or a merge train.

1. **Check again.** Run `dg vcs-provider merge-state <n>`. Auto-merge, or the MR on a merge train, stops the run as in step 1.7.
2. **Stacked children.** `dg vcs-provider list-prs --base <headRefName>`. Keep rows with `state` `OPEN`. For each child, run `dg vcs-provider merge-state <child>`. `autoMerge` or `inMergeTrain` is true → stop with `land: child-auto-merge: take !<child> off auto-merge or its merge train first.` GitLab moves up to four children when a merge deletes the source branch. Land does not trust it and moves each child in 5.8.
3. to 7. As in workflow.md steps 5.3 to 5.7, with these changes:
   - The files changed come from `git -C <checkout> diff --name-only <diffBase> <sha>`.
   - The merge command for later is the one in step 5.8 here.
   - Without `--auto`, ask in the main loop. Only `Merge now at <short sha>` merges. `Not yet (I will review)` is the first option and the default.
8. **Check the head again, then merge.** On "Merge now", or with `--auto`, read `headSha` from `dg vcs-provider view-pr <n>`. When it differs from `sha`, do as workflow.md step 5.8 says for a changed head. When it is the same:

   1. **Move the children.** For each child from 5.2, run `dg vcs-provider retarget-pr <child> --base <baseRefName>`. When one fails, set back each child already moved (`dg vcs-provider retarget-pr <child> --base <headRefName>`), stop with `land: retarget-failed: could not move !<child> to <baseRefName>.`, and do not merge.
   2. Run:

   ```sh
   dg vcs-provider merge-pr <n> --sha <sha> <squashFlag>
   ```

   `<squashFlag>` comes from step 1.8. The command merges only when the MR head is `<sha>`, and it removes the source branch on GitLab. The local branch and its worktree stay.

   - Exit `0` → success. `mergeCommit` is `mergeCommitSha`, else `squashCommitSha`, else `sha` (a fast-forward).
   - Exit `1` with `reason` `head-moved` → set each child back with `dg vcs-provider retarget-pr <child> --base <headRefName>` first. Then handle it as a changed head above.
   - Any other failure, or the harness, auto mode or a hook blocks it → first read `state` from `dg vcs-provider view-pr <n>`. `MERGED` → success. Otherwise set each child back with `dg vcs-provider retarget-pr <child> --base <headRefName>` and report each one. Then stop with `land: merge-refused:` and the `reason` and `message`. For a block, print `! dg vcs-provider merge-pr <n> --sha <sha> <squashFlag>` for the human to run, and tell the human that the children are on `<headRefName>` again. Never retry it another way.

GATE: the human answered "Merge now" in this turn, or typed `--auto`, and the MR is `MERGED`; or the run stopped at "ready for your review" with the merge command printed.

## Step 6 — Check the children

GitLab does not close the children of a deleted source branch. Check each one with `dg vcs-provider view-pr <child>`.

- Open, `baseRefName` is `<baseRefName>` → report it as moved. With a squash merge, add that it will likely need `/dg:catchup` before it lands.
- Open, `baseRefName` is `<headRefName>` → run `dg vcs-provider retarget-pr <child> --base <baseRefName>` and report it.
- Closed or merged → report its state.

## Stack mode

`--stack` runs as the stack mode section of workflow.md says. Walk the stack with `dg vcs-provider list-prs --base <headRefName>`. Each MR gets steps 1 to 6 of this file. Land merges each MR itself with `merge-pr --sha` at its tested SHA. It never adds an MR to a merge train and never turns on auto-merge.

## Step 7 — Final report

As in workflow.md step 7, with `!<n>`.
