# Details

## Provider mapping

`postReview` in the repository's `pkg/skills-cli/src/provider/` accepts one
compiled review and handles the provider-specific publishing requests.

| Verdict | GitHub | GitLab |
|---|---|---|
| request_changes | one review, `event: REQUEST_CHANGES` | draft notes, then `bulk_publish` with `reviewer_state: requested_changes` |
| approve | `event: APPROVE` | `bulk_publish` with `reviewer_state: reviewed`, then `POST .../approve` |
| comment | `event: COMMENT` | `bulk_publish` with no `reviewer_state` |

GitHub reviews pin to the PR's head commit at post time. `post --head-sha <sha>` instead
pins the review to that reviewed commit and rejects a changed PR head before any review
mutation. GitLab positions carry the MR's `diff_refs` SHAs. Both providers reject a comment on a line outside the diff, so `compile`
resolves every anchor against the parsed hunks first. A finding whose line misses the diff
posts as a file-level comment on its file: on GitHub a `subjectType: FILE` thread added to a
pending review, which is then submitted; on GitLab a draft note with `position_type: file`.
A finding that names no file in the diff is not posted. It still counts in the tally, and
the body says how many were not posted. The body lists no findings; every posted finding is
a direct comment. GitHub allows one pending review per user per PR, so `post` deletes a
stale pending review left by a killed run and tries once more.

## Own-PR fallback

GitHub refuses approve and request-changes from the PR author. It also refuses approve
from a `GITHUB_TOKEN` when the repo does not let GitHub Actions approve pull requests. The
adapter retries both as comment and returns `degraded: true`. GitLab may refuse approve when author approval is
off; the drafts and summary still publish, and the result is `degraded: true`. The body
always states the verdict, so the reader still sees it.

## Dedupe rule

Before posting, `compile` lists every thread on the PR, resolved ones included. A thread is
thrash's when its first comment starts with a thrash tier emoji, and, with `--reviewer
<login>`, when that login opened it. A new comment is dropped as a duplicate when an
unresolved thrash thread sits on the same path and line. A Medium, Low or Nit comment is also
dropped when only resolved thrash threads sit there; a Critical or High comment posts again.
Dropped duplicates still count in the tally and the verdict. Under `--policy`, a current
finding matches at most one counted, unresolved, unanswered earlier finding at the same
anchor; the pair counts once at the higher severity. A current finding on an answered, unresolved thread still
counts even when its inline comment is suppressed. Settled Medium, Low and Nit findings
stay out of policy tallies.

A thread matches a finding only when path, line and diff side all agree, so a comment on
removed code (LEFT) never pairs with or settles a finding on added code (RIGHT) at the same
line number. A thread whose provider reports no side matches either side.

Policy compilation requires a successful thread lookup, and so does compiling a delta review
(see Re-review diff). A failed lookup stops compilation instead of treating unavailable
history as empty. Otherwise dedupe remains best effort and compilation can continue after a
lookup failure.

## Finding fields and summary shape

`compile` reads these optional fields from each finding and renders them. The tier rules
above are unchanged.

| Field | Effect |
|---|---|
| `class`, `otherPlaces` | One inline comment on the first copy, ending "Same class (`class`) at: `file:line`, ...". The Warning callout adds "`Class` in N places: ..." (the first copy plus `otherPlaces`). Classes merge by lowercase name. |
| `preExisting: true` | Inline: tier, a `Pre-existing` marker, then "This PR did not add it, and it does not block." Never in the tally or the verdict, and an earlier thread with the marker is not an open finding. The summary lists it under a "Pre-existing" bullet. |
| `tag` | Shown as inline code after the tier. The persona's security checklist (secrets, injection, authn and authz, workflow permissions, unsafe deserialization, SSRF) sets `"tag": "security"`. It runs in the same pass; there is no extra agent. |
| `kind: "improvement"` | See Improvements below. `tier` is optional for these. |

`compile` merges findings of one class before it posts or tallies, so chunks that each
report the class leave one finding. The first copy by path and line stays, its tier rises
to the highest in the group, and every other place joins `otherPlaces` once. A pre-existing
finding merges only with other pre-existing findings of that class, so it never hides a
blocking one.

The body hides the bug class names of this review's posted findings in
`<!-- dg:thrash-classes ["swallowed error"] -->`: a JSON array of lowercase names, written
only when a finding has a class. A later run reads it back for the repeated-class hint
(see below). A second hidden tag, `<!-- dg:thrash-unposted ["key"] -->`, lists the keys of
blocking findings that no inline comment carries (see Re-review diff).

Summary order: a heading, then the tally line (`💀 🔥 ⚠️ 🧹 🔬`, then `💡` when improvements
are on, `**Round:**`, `**Verdict:**`, comment counts), then the optional sass line. Next come
the callouts, each a bold label and one short bullet per item: Important (the round note),
Note (**What changed**, then **Re-review** when given), Tip (**Strengths**), Warning
(**Opportunities**, then bug classes). Plain bullets follow: **Cleared** when given, and
**Pre-existing**. Then the trigger line and the notes about dropped findings.

`diff` and `compile` fill the Re-review and Cleared values. `reReview: { sha, files, lines }`
renders "Only the diff since `sha7`: N files, M lines." and `cleared: { fixed, sha, answered }`
renders "N fixed in `sha7`, M answered." Each part shows only when non-zero, and a missing
value leaves its slot out. The verdict reason counts open findings only, for example
"Request changes. 1 high finding is open."

### Clearing rule

A thrash thread stops counting as open in the verdict tally when either of these holds:

- Someone other than the thread's opener replied in it. These count as "answered".
- A later commit fixed it: the thread is outdated (GitHub says its anchor line no longer
  exists in the diff) and the re-review does not find the same finding again. These count as
  "fixed in `sha7`", where the sha is the head from `compile --head-sha`.

"The same finding" means the same file and the same key. The key is the class key (the
lowercase class name with punctuation turned into spaces) when the finding has a class, and
the title key otherwise. Each inline comment ends with a hidden
`<!-- dg:thrash-finding "key" -->` so a later round reads the key back. A grouped class
(one with `otherPlaces`) writes `{"key":"...","places":["a.ts:2","b.ts:9"]}` instead: the
first copy plus every other place. When the re-review finds the same finding at a new line,
or anywhere in a file the thread recorded, the old thread stays open and the new finding is
not counted or posted a second time; the pair counts once at the higher tier. A grouped
thread absorbs a returning finding whether or not its own anchor is current. A thread with
one place absorbs one only after its anchor went outdated, so a second finding with the same
title in the same file still posts its own thread.

A thread with recorded places clears only when every file in them is in the diff under
review. After a delta review, a class fixed in some of its files stays open until the
others show up in a delta, a person replies, or the thread is resolved. A thread with one
place clears as described above, whether or not its file is in the delta.

Clearing runs before the policy phase is chosen. `requiresClear` and the `nits` filter see
the open earlier findings that remain after clearing, so a fixed blocker no longer holds
the review in an earlier phase.

A cleared thread stays unresolved on the provider, so the review body names it in a hidden
`<!-- dg:thrash-cleared ["threadId"] -->`. Each round reads the marker of the latest thrash
review, leaves those threads out of the open tally, the phase choice and later clearing, and
writes the ids forward with any it clears itself. A delta that omits a cleared class's files
therefore does not reopen it. A cleared thread never absorbs a finding: if the class
returns, it counts and posts as new. `compile` fails when the review lookup fails under
`--policy` or on a delta review, since a missing marker would reopen cleared findings.

A thread without that marker (posted by an earlier version, or a finding with no title and no
class) cannot be judged. It is never cleared by a fix and never absorbs a new finding, so it
stays open until someone answers or resolves it.

Clearing changes the verdict tally and the Cleared line only. It never resolves a thread and
never posts a reply. Without `--policy`, a full review's tally holds only the current
findings, so there the Cleared line is the only effect. A delta review shows only part of
the PR, so without a policy its tally also holds the open earlier findings that remain after
clearing, and an open blocker in an untouched file keeps blocking.

### Re-review diff

From round 2, `diff` reviews only what changed after the bot's last review. It lists the PR's
reviews, takes the `commit_id` of the latest submitted review whose body holds the
`<!-- dg:thrash-review -->` tag (and, with `--reviewer <login>`, whose author is that login),
and asks the provider for the diff from that commit to the head. On GitHub that is the compare
API: `compare/<sha>...<head>` must report status `ahead`, then the diff is fetched with the
`application/vnd.github.diff` media type. The review falls back to the full PR diff when the
commit is gone (force push), is not an ancestor of the head, equals the head, the compare call
fails with 404 or 422, the review list cannot be read, or the thread lookup fails, because
the delta tally needs the open earlier threads. It also falls back while the latest thrash
review lists unposted blockers.

Unposted blockers are findings that count in the tally but have no inline thread, so a delta
review would lose them: those over the comment cap, below `--min-tier`, folded by the nit
ladder, naming no file in the diff, or dropped as a duplicate of a thread that does not hold
them. An open counted thread holds a finding only at the same or a higher tier and only
when it recorded every file the finding names, so a duplicate is recorded when its thread is
lower tier, pre-existing, answered, already holds another finding, or never recorded one of
the finding's files. A thread cannot be edited, so a class that grew a new file stays
unposted, and the rounds stay on the full diff, until the recorded files are fixed and the
remaining place posts its own thread. Only a finding whose tier has a limit in the active
verdict table (the policy phase or the spice table) is recorded. `compile` writes the keys,
or the place when a finding has no key, into `<!-- dg:thrash-unposted ["key"] -->`. Reviews
stay on the full diff until one lists none. Only the tier limits of the phase the round
selected count, so an unposted finding in a tier that only a later phase limits is not
recorded.
Compiling a delta review fails when the thread lookup fails, since approving without the
earlier threads could drop an open blocker.

`diff` prints `reReview: { sha, files, lines }` and stores it in the plan file. `compile`
reads it from there, so the summary says "Only the diff since `sha7`: N files, M lines."
`lines` counts added plus deleted lines. The context file names the sha, so the agents know
they see part of the PR. A base branch merged into the PR since the last review shows up in
that diff too.

The agents read the delta, but a provider reads comment lines against the whole PR, and a
delta's old-side numbers belong to the last reviewed head, not the PR base. So `diff` also
saves the full PR diff beside the delta (`<slug>.pr.diff`, `prDiffPath` in the plan) and
`compile` maps every anchor onto it. A new-side line stays a line comment only when the PR
diff shows that line. Any other finding posts as a file comment on its file: a line the PR
diff lacks, and an old-side line on removed code. A finding on a file the PR diff does not
contain, for example one the delta reverted, is not posted and counts like an unanchored
finding. Dedupe and clearing use the same mapped anchors.

`dg thrash action prepare` passes `--reviewer` with the bot login and `publish`
passes `--head-sha`, so the Action follows the same rules.

### Repeated-class hint

When a finding has a class, `compile` reads the thrash reviews on the last 10 merged PRs of the
same repo (`CLASS_HISTORY_PRS` in `thrash/constants.ts`). It parses the hidden
`dg:thrash-classes` marker of each and counts PRs per class key, once per PR. When a class in
the current review appears in 3 or more PRs (`CLASS_HINT_MIN_PRS`), the summary adds a bullet
under the class name: "This class came up in K recent PRs. Consider a rule in
docs/code_review.md or a lint check." A failed history read prints a note on stderr, skips the
hint, and does not fail the review. GitLab has no history to read, so it never shows the hint.

### Round note

With a `round` above the policy's `reconsiderAfter` (default 3) and a verdict that would
request changes, the summary adds an Important callout: "Round N, and a blocker is still
open." and "Try a new approach, or ask a person to review." The verdict does not change.
It still shows when `--max-event` turns the post into a comment.

### Improvements

Opt-in: `compile --improvements`, or a policy with `improvements: true`; the Thrashley
action reads the `improvements` input (`THRASHLEY_IMPROVEMENTS`). At most 3 post, or the
policy's `maxImprovements`; the rest drop. An improvement posts as "💡 **Improvement** `topic`
body" plus "Optional. This does not count toward the verdict, and you do not need to
reply." It skips `--min-tier`, the nit ladder and the comment cap. It never counts in the
tally and never holds a thread open. An earlier improvement thread on the same line, resolved
or not, stops a repost. The tally line shows `💡 N` only when improvements are on.

## Nit ladder and `--min-tier`

Spice 1 posts no nits, 2 up to 5, 3 up to 10, 4 up to 20, 5 posts all. Overflow is not
posted; the nit count in the body shows how many folded. `--min-tier` replaces the ladder: `--min-tier nit` at
spice 1 posts every nit, `--min-tier medium` at spice 5 posts none. `--min-tier` only
changes which comments post. Every finding, posted or dropped, still counts in the tally
and the verdict.

## Splitting a large diff

`planChunks` in `pkg/skills-cli/src/thrash/core.ts` runs only when changed lines exceed `LARGE_DIFF_LINES`.

- Files are sorted by path, then grouped by top-level directory. A directory over the
  limit splits into its subdirectories, then into single files. Neighbors pack into a
  chunk in path order until the limit, so related files stay together.
- A file is cut by hunks only when it alone exceeds the limit. A single hunk over the
  limit is cut by lines.
- Files fall into four categories: source, tests, docs, generated. Chunks hold one
  category until the cap forces a merge. Tests, docs, and generated match by path patterns in `pkg/skills-cli/src/thrash/core.ts`.
- Chunks run source, tests, docs, generated. Generated, lock, and vendored files fill at
  most one chunk; the rest are `skipped` and named in the summary.
- At most `MAX_CHUNKS` chunks run. When the plan has more, the cheapest neighboring pair
  merges, same category first, until the count fits. A merged chunk can pass the limit.
  Every non-skipped file is reviewed, and the verdict comes from the tally alone.

`diff` writes `<slug>.plan.json` next to the diff. `compile` reads it, requires a
findings file for every reviewed chunk, merges them, and drops a finding that repeats the
same path, line, side, and text, keeping the higher tier. The merged set is then coalesced
by bug class, and gets the usual tally, verdict, nit ladder, and thread dedupe. The body does
not list the chunks.

`plan.json` stores the context, annotated and findings paths relative to its own folder,
and `compile` resolves them against the folder that holds the plan. A copied scratch
folder therefore compiles from its own findings. A stored path that escapes the folder
(`..` or an absolute path elsewhere) is refused. An older plan with absolute paths still
works while those paths sit inside its folder; otherwise `compile` asks you to run `diff` again.

## Bundles, verification and consolidation

With a code tree (`repo.source` `cwd`, `clone` or `api`), `diff` plans one bundle for each concern
instead of splitting by size. A concern is a group of changed files that depend on each other, or
that share a test, found by `investigate`. A diff of `TINY_DIFF_LINES` (100) changed lines or fewer is one
bundle. A concern over `BUNDLE_TARGET_LINES` (400) splits into parts. `MAX_CHUNKS` (8) bundles at most
run, and the limit wins over the target. Each bundle has a context file (`contextPath` of the chunk)
with its files, symbols, dependents and tests; the reviewer gets it as `BUNDLE`.

`triage --stage merge` numbers each finding `c<chunk>-<n>` and writes one verify task for each
finding in scope. A task holds the finding fields, `side`, `class` (or null), `otherPlaces` (empty when none), `diffPath` (the annotated diff of the
finding's chunk, or null), `bundleContextPath` and `verdictPath`. Every `critical`, `high` and `medium` finding is in scope. A `low` finding is in
scope only when the verdict table of the spice limits `low` (spice 5). Nits and improvements are
never in scope. At most `VERIFY_TASK_CAP` (16) tasks run for a review, highest tier first. The rest are listed in
`overCap` and stay unverified. A verifier writes `confirmed`, `rejected` or `adjusted` (a new tier)
to its `verdictPath`. A `confirmed` or `adjusted` verdict may add `otherPlaces`, the subset of the
task's places where the claim holds; the finding keeps only the places in both lists, and a verdict
without `otherPlaces` changes nothing. A `rejected` verdict rejects the whole finding. A missing verdict file means unverified, and the finding stays in the review.

`REPO_PARTIAL: yes` marks a tree that holds only the files of the diff (`repo.source` `api`). A
reviewer follows its no-`REPO` rule for a claim that needs another file: a question, medium at most.
A verifier replies `NO_REPO <id>` and writes no verdict when a file that it needs is missing. The
finding stays unverified; it is never rejected for a missing file.

A rejected finding posts no comment and does not count in the tally or the verdict. It still holds
the earlier thrash thread that it matches, so that thread is not cleared as fixed. The summary adds `<N> findings rejected on verification.` The review
file lists each rejected finding with its reason. A finding that no verifier checked adds
`<N> findings not verified.`

`triage --stage apply` writes `<slug>.verdicts.json` and `<slug>.consolidate.input.json`, and prints
`consolidatedPath`. With more than one bundle, a `dg:thrash-consolidate` agent reads the input and
writes the consolidated file. It may change only `title`, `body`, `class`, `otherPlaces`, `changed`,
`strengths` and `opportunities`. It never changes `tier`, `path`, `line` or `side`, never adds a
finding, and never adds back a finding from `rejected`. A repeat in more than one bundle becomes one
finding with `class` and `otherPlaces`, and no input finding is left out.

`compile` reads three sources in this order: the consolidated file, then the consolidate input,
then the chunk findings files. A file that does not parse, or a consolidate input that is missing
or corrupt, prints a warning and `compile` falls back to the next source.

### Checkout cleanup

`diff` puts a clone or an API tree in the thrash scratch folder. A local target uses the live
working tree, and nothing ever deletes it. `post` removes a scratch tree after it publishes, and
`post --dry-run` removes it too, so a report-only run leaves no tree. `post` removes only a tree
inside the thrash scratch folder. A stacked run shares one clone and uses one detached worktree for
each PR; its `post --dry-run` loop removes each of them. A verifier or a consolidator never changes
`REPO`.

## Report-only (`--dry-run`)

`post --dry-run`, or `DG_THRASH_DRY_RUN=1` (also `true` or `yes`) in the environment,
prints `{ dryRun: true, url, requestedVerdict, review }` and returns. It does not detect
the provider, call `gh` or `glab`, or write `.posted.json`. It still refuses a local target
and a review compiled for another URL. Because it skips provider detection, a URL on an
unsupported host previews cleanly even though a real `post` would fail. `/dg:thrash -n` exports the variable at the start of the
run and passes the flag, so report-only is safe even when a step runs by mistake.

## Stacks with merged or closed PRs

`stack` lists open PRs, adds the target if it is not open, then, for each base branch no
candidate owns, asks for PRs of any state with that head branch, until no base is left.
It never asks about the default branch, so a merged main-to-release PR cannot become the root of every stack.
It never lists the repository's whole PR history. PRs join by head and base branch; when
a branch name was reused, the open PR owns it, else the newest. A closed PR is found when
it sits on the chain's base side; closed PRs branching off an open one are not searched. Only open PRs get a diff and a
review. A merged PR is never reviewed again: it stays in the stack as context, each open
PR's context file lists it under "Merged earlier in this stack", and its `statusPath`
tallies as "merged (context only, not reviewed)". A closed unmerged PR tallies as
"closed without merging (not reviewed)". GitHub and GitLab behave the same.

## Local mode

`.` or a path resolves the repo root, then diffs the working tree against the fork point
(merge-base with the upstream or default branch, `--base` to override), scoped to the
path. Untracked files are skipped and listed. The same split and merge apply. `compile` writes
`<root>/.agents/code-review/YYYY-MM-DD-HHMMSS-NNN.md` in the shape `/dg:address -l` parses,
with tiers mapped to its severities: critical and high → high, medium → medium, low and
nit → low. A file-level finding gets a `## path (whole file)` section. A finding with no file
in the diff is terminal-only in this mode. Nothing posts.

## Headless options for a CI runner

`compile` takes these extra flags, for a runner such as a GitHub Action:

| Flag | Effect |
|---|---|
| `--heading <text>` | Starts the summary with `## <text>` in place of `## Thrash review` and the spice. A hidden `<!-- dg:thrash-review -->` tag stays at the end, so the stale-pending-review cleanup still knows the review. |
| `--round N` | Adds `**Round:** N` to the summary, and picks the policy phase. The caller counts its own earlier reviews. |
| `--policy <file>` | YAML verdict rules in place of the spice table (example below). The verdict counts the new findings plus every open earlier thrash finding (not resolved, no reply from someone else), and a re-found open finding counts once. |
| `--max-comments N` | Posts at most N inline comments, highest tier first. The rest are listed in the summary and still count; blocking ones also go into the unposted marker (see Re-review diff). Overrides the policy's `maxComments`. |
| `--max-event <event>` | The highest event the review may submit: `auto` (default), `approve`, `request-changes` or `comment`. A verdict above it posts as a comment, and the reason says so. |
| `--reviewer <login>` | Only threads this login opened count as thrash's, for dedupe and for open findings. A trailing `[bot]` is ignored. `diff` takes it too, to find the bot's last review. |
| `--head-sha <sha>` | The head being reviewed. Names the commit in the Cleared line. |
| `--improvements` | Turns improvements on. A policy `improvements: true` does the same. |
| `--sass` | Adds one line from the fixed list in `thrash/sass.ts` to the summary, picked from the verdict and the highest tier, seeded by the PR number and round. Never in an inline comment. It changes no verdict or tier. |

`THRASH_EXECUTION_CONTEXT={"origin":"action"}` labels the trigger "Automatic (CI)", and `"origin":"daemon"`
labels it "Automatic (daemon)". An automatic trigger starts with the bot marker `🤖 `. `THRASH_BOT_PREFIX` replaces
the marker, for example with `[bot] ` on a host that mangles emoji. A `"model"` in the context adds the
orchestrator model to the line: ``**Trigger:** 🤖 Automatic (daemon) · orchestrator model `claude-opus-5-5` ``.
It names the model that ran the review job, not the chunk reviewers. A manual review gets no marker.

`dg thrash action prepare|review|publish` runs these steps for the Thrashley GitHub Action and its GitLab CI
template. It reads its inputs from `THRASHLEY_*` variables, counts rounds from the bot's own reviews, reads the rules
doc and policy from the PR's base commit, and runs one `proxy` job per chunk with `DG_PROXY_NO_SHELL=1`. State passes between phases in
`$THRASHLEY_WORK/state.json`. `prepare` reads the PR head SHA before and after fetching the
diff, rejects a head change, and saves the reviewed `headSha` in that state. `publish`
passes it to `post --head-sha`, so a push during review requires fresh preparation and
review before publication. The review remains pinned to the saved SHA if a push races
with submission.

With `GITLAB_CI=true`, it reads the MR from the `CI_MERGE_REQUEST_*` variables instead of the event file and calls
`glab api` instead of `gh`. It skips an MR whose source project differs from the target project. It counts rounds
from the bot's summary notes. With no `THRASHLEY_BOT_LOGIN`, it posts as the username of the `glab` token. Every
GitLab round reviews the full diff, because GitLab has no review object to anchor a delta to.

A policy file:

```yaml
maxComments: 10
reconsiderAfter: 3
improvements: true
maxImprovements: 3
phases:
  - name: strict
    through: 3
    block: { critical: 0, high: 0, medium: 0, low: 4 }
  - name: relaxed
    requiresClear: [critical, high]
    nits: false
    block: { critical: 0, high: 1 }
```

`reconsiderAfter`, `improvements` and `maxImprovements` are optional; the values above are the
defaults for the first and last, and `improvements` defaults to off.

Each `block` entry is the count a tier may reach; one more requests changes. Only open findings count, so a round
with no open finding approves in every phase, strict or relaxed. A missing tier
has no limit. A round uses the first phase whose `through` covers it, or the last phase. A
phase whose `requiresClear` tiers still have an open earlier finding is not entered, so the
round stays in the phase before it. `nits: false` posts no nits.

`DG_PROXY_NO_SHELL=1` makes `dg proxy copilot` deny shell, URL and built-in MCP tools,
so a reviewed diff cannot steer the agent into running commands. Other backends refuse to run
with it set.

## Known gaps

- The review body uses `> [!NOTE]`-style alerts and `<span title>` hover text. Both are
  checked against GitHub's renderer only. GitLab rendering is untested.
- GitLab adapter behavior is verified against fixtures. A live MR run requires an
  installed, authenticated `glab`; see https://gitlab.com/gitlab-org/cli.
- A GitLab `bulk_publish` with zero draft notes and a `reviewer_state` is untested live.
