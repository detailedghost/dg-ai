# Developer Guide

## Repository Layout

```text
pkg/
  common/      @dg/common — shared types + pure functions
  dg/          @dg/dg — the `dg` command; routes the three command trees as flat commands
  extension/   WXT MV3 browser extension (was extension-src/)
  dg-daemon/   loopback HTTP+WS chat daemon — compiled into `dg`
  dg-agent/    agent-facing CLI for the daemon — compiled into `dg`
  inbox/       reusable inbox providers/workflows, lazy generators, runtime seams
  ssms/        SMS providers (google Messages for Web, signal-cli) and the ssms CLI
  skills-cli/  CLI framework — compiled into `dg`
  launcher/    @dg/launcher — compiled program build, bundle tarball for the 6.3 bridge
  skills-test/ smoke tests — skills reference the right packages, install logic
native/        C# NativeAOT front door (dg); Dg.slnx, src/, tests/, budgets/
plugins/dg/
  skills/      AI instruction layer — SKILL.md + references for each skill
               (the canonical tree; both .claude-plugin/plugin.json and
               plugins/dg/.codex-plugin/plugin.json point here)
    google-sms-cleanup/ SKILL.md for Messages for Web cleanup (`dg ssms`)
docs/          Documentation
.github/       CI workflows
```

## Getting Started

```bash
# Clone and install all workspace deps at once
git clone https://github.com/detailedghost/dg-ai
cd dg-ai
bun install        # wires the @dg/* workspace symlinks across every package
```

Bun builds and tests every TypeScript package. Building `native/` also needs the
.NET SDK; see [native/ (the C# front door)](#native-the-c-front-door).

## Per-Package Commands

### pkg/extension (browser extension)

```bash
cd pkg/extension
bun run dev          # WXT dev server
bun run build        # production build → .output/
bun run lint         # tsc --noEmit
bun test             # unit tests
bun run zip          # build + zip for Chrome
bun run zip:firefox  # build + zip for Firefox
```

### pkg/skills-cli (CLI)

```bash
cd pkg/skills-cli
bun src/index.ts --help          # run locally
bun run lint                     # tsc --noEmit
bun test                         # unit tests
bun run build                    # build the bundle tarball (runs pkg/launcher build)
```

Skills-only install copies `plugins/dg/skills` and does not fetch release
binaries. From the repo root, `mise run install:skills` runs
`bun pkg/skills-cli/src/index.ts install --skills-only`. The file list is
`filesToInstall` in `@dg/common`; the copy is `installSkillTree` in
`@dg/common/node`. See [ADR 0001](adr/0001-skills-only-install.md).

### pkg/launcher (compiled program)

dg ships one compiled program, `dg`, for each platform. `bun build --compile`
turns the dispatcher, the three command trees and the code-split chunks into one
executable. See [ADR 0055](adr/0055-one-dg-program-with-flat-commands.md).

```bash
cd pkg/launcher
bun build.ts --compiled linux-x64 --outdir /tmp/dg-build   # one compiled program: /tmp/dg-build/dg-linux-x64
bun build.ts --compiled all --outdir /tmp/dg-build         # every platform key
bun build.ts --outdir /tmp/dg-build                        # no --compiled: the bundle tarball only
bun test                                                   # dispatch, build, size and startup budgets
```

From the repo root, the same builds run as `bun pkg/launcher/build.ts --compiled <key|all> --outdir <dir>`.
A key is one of `linux-x64`, `linux-x64-baseline`, `linux-arm64`, `darwin-x64`,
`darwin-arm64`, `windows-x64`, `windows-x64-baseline` and `windows-arm64`. The
asset is `dg-<key>`, with `.exe` on Windows. A compiled program runs with
`./dg-linux-x64 --version`.

The release also ships the C# front door as `dg-front-<rid>`, with `.exe` on
Windows, for `linux-x64`, `linux-arm64`, `osx-x64`, `osx-arm64`, `win-x64` and
`win-arm64`. The two x64 baseline keys share the x64 front door. Install puts the
front door at `dg` and the Bun program beside it as `dg-core`. The native phone
listener needs SQLite, so the release also ships that library per RID as
`dg-sqlite-<rid>.so`, `.dylib` or `.dll`. Install checks it against `SHA256SUMS`
and puts it beside `dg` as `libe_sqlite3.so`, `libe_sqlite3.dylib` or
`e_sqlite3.dll`. A failed fetch or check only keeps the Bun phone listener.

Without `--compiled`, the build writes `dist/lib/dg.js`, `dist/lib/chunks/` and
`dist/dg-lib-<v>.tar.gz`. The release ships that tarball and `runtime.json` for
two minor releases, only so a 6.3 install can update. The tarball has no other use.

The build runs the tour player build (`pkg/tour-ui`) and the local pages build
(`pkg/pages`) first, because the compiled program embeds their output.
`playwright-core`, `@dg/inbox` and the phone code (`nostr-tools`) are named
chunks, so a command that does not need them never loads them.

Two budget tests guard startup:

- `startup-budget.spec.ts`: the median of 7 warm `<program> --version` runs may
  add at most 20 ms to a Bun process that writes one line. CI multiplies the
  budget by `DG_BUDGET_SCALE`.
- `size-budget.spec.ts`: `dg.js` is at most 16 KB with no static import,
  `dist/lib` is at most 12 MB, the tarball is at most 4 MB, and `--help` does
  not load the `pw`, `inbox` or `nostr` chunks.

`pkg/launcher/runtime.json` pins the Bun version that builds the compiled programs, and the sha256 of each platform
zip that the 6.3 bridge still reads. Change it only with `bun scripts/bump-runtime.ts <version>`; see
[Bump the Bun runtime](install.md#bump-the-bun-runtime).

#### Add a command

A file in `pkg/skills-cli/src/commands/` registers its command name, help and
options, and imports the feature only inside the action. Its only static imports
are `commander` types, `../utils/lazy-command`, `../utils/legacy-command`,
`../utils/cli-only`, `../utils/ext-flag` or a sibling command file.
`lazy-commands.spec.ts` enforces this and checks the `--help` command list.

```ts
import type { Command } from "commander";
import { registerLazyLegacy } from "../utils/lazy-command";

export function registerJot(program: Command): void {
  registerLazyLegacy(program, {
    name: "jot",
    description: "Save a short note or a session handoff",
    load: async () => (await import("../jot")).jotSpec,
  });
}
```

Add the register call to `src/register-all.ts` and the name to the golden list
in `lazy-commands.spec.ts`. A command returns its exit code or sets
`process.exitCode`; it never calls `process.exit`, so the entry point can drain
output. A long-lived command keeps `main` pending with `forever()` from
`@dg/common`. To start a sibling program, use `programCommand()` from
`@dg/common/node/program`. A service unit or detached process uses
`launcherCommand()`, which names the stable `current` links.

### Wave 2a CLI commands

These commands run from the installed `dg` program, without
a Bun of your own, the extension, or the daemon. CLI-only installation includes the stash, proxy, and
clipboard skills. `vcs-provider` has no separate skill. Skills-only installation
copies instructions and references; it does not install these runtime tools.

#### Artifact paths and clipboard capture

`dg stash [flags] <tool> [name]` prints one absolute path and creates its
parent (the directory itself when you omit the name). Never construct the
bucket paths yourself.

| Scope | Flag | Path |
| --- | --- | --- |
| Scratch | `--scratch` (default) | `$AI_SCRATCH_DIR/<tool>/<cwd-hash>`; default root `/tmp/ai` |
| State | `-s`, `--state` | `$AI_STATE_DIR/<tool>/<project-hash>`; default root `${XDG_STATE_HOME:-$HOME/.local/state}/ai` |
| Current worktree | `-a`, `--agents` | `<worktree>/.agents/<tool>` |
| Main worktree | `-m`, `--main` | `<main worktree>/.agents/<tool>` |

`-G`/`--global` removes the scratch/state bucket; repository scopes reject it.
`-u`/`--unique` generates a name and treats a supplied name as its suffix.
`-r`/`--root` prints only the root without requiring a tool.
`-C`/`--dir <dir>` resolves paths for another directory. Git supplies worktree
identity; repository scopes require a Git checkout. Usage errors exit 1.

```bash
dg stash --state review handoff.md
dg stash --main review findings.md
dg clipboard-image "$(dg stash -a -u clipboard .png)"
```

`clipboard-image` needs `wslpath` plus `powershell.exe` on WSL, `wl-paste` on
Wayland, or `xclip` on X11. Its explicit destination saves a PNG; `--scratch`
keeps a temporary PNG and prints its path; `-` emits PNG bytes. Without arguments
it saves under `.agents/clipboard`. The clipboard skill chooses its default
unique repository path through stash instead. Neither command needs a legacy
helper on PATH.

`dg format [file|-]` reads Markdown from a file or stdin and picks one target: `--markdown` (default),
`--teams`, or `--slack`. The default and `--slack` copy plain text; `--teams` copies HTML with a
plain-text fallback. `--print` writes to stdout and leaves the clipboard alone. The clipboard writer
is `copyToClipboard` in `@dg/common/node`:

| Platform | Tool | What it sets |
| --- | --- | --- |
| WSL, HTML | `powershell.exe -NoProfile -STA` | A .NET `DataObject` with `Html` (CF_HTML header, UTF-8 byte offsets) and `UnicodeText`. Content passes as temp files from `wslpath -w`. |
| WSL, text | `clip.exe` | UTF-16LE with no byte-order mark. |
| macOS, HTML | `osascript -l JavaScript` | `NSPasteboard` `public.html` and `public.utf8-plain-text` in one write. |
| macOS, text | `pbcopy` | UTF-8 text. |
| Wayland | `wl-copy` | One type per copy: `text/html` or `text/plain`. |
| X11 | `xclip -selection clipboard` | One type per copy: `text/html` or `text/plain`. |

`dg standup [--date YYYY-MM-DD]` prints `{date, title, previous}` as JSON. `previous` is the workday
before `date`: Friday for a Monday.

`dg clockout` builds and guards a weekly Clockify timesheet. Every subcommand prints JSON. Put
`--time-zone <IANA>` before the subcommand.

| Subcommand | What it does |
| --- | --- |
| `week [--today YYYY-MM-DD]` | Prints the last completed Monday-Friday week. It needs no credential. |
| `inspect [--week YYYY-MM-DD] [--history-days 0-93]` | Prints the week's entries, the projects seen in history plus `default_project` with their active tasks, and history patterns. History defaults to 90 days. |
| `preview --plan FILE` | Resolves project and task names, schedules each entry from 09:00 local or after the last entry that day, and fails unless every weekday totals exactly 8h with existing entries counted. |
| `apply --plan FILE --confirm` | Runs the preview guard on live data, creates the entries, then verifies. A failure midway prints `created` and `remaining`, exits 1 and deletes nothing. |
| `verify --week YYYY-MM-DD` | Prints `days`, `totalHours` and `exact`. |
| `submit --week YYYY-MM-DD --confirm` | Verifies an exact week, refuses when a pending or approved request exists for that week, then submits it. |

The plan is `{ weekStart, timeZone?, entries: [{ date, project, task?, description?, minutes }] }`
with names, never ids. `apply` and `submit` do nothing without `--confirm`. A running timer that
started on or before the week's last day blocks the week. The client sends the key only in the
`X-Api-Key` header, refuses redirects, retries GETs a bounded number of times, never retries a POST,
and builds errors from the status and a path template only. Settings are in [config](config.md).

`dg snipe` runs a saved shop recipe in the real browser and buys once under a limit. It is TypeScript in
`pkg/skills-cli/src/snipe`, and the skill is `/dg:snipe`. See [ADR 0074](adr/0074-dg-snipe-runs-a-saved-shop-recipe-in-the-real-browser-and-buys-once-under-a-limi.md)
and the runbooks [Snipe](runbooks/snipe.md) and [Snipe final check](runbooks/snipe-final-check.md). Run it from a checkout with
`bun pkg/skills-cli/src/index.ts snipe <verb>`.

| Verb | What it does |
| --- | --- |
| `recipe save <file>` | Checks a recipe file and stores it for its shop. Prints `shop`, `hash`, `pages`, `steps` and `proven`. |
| `recipe show [shop]` | Prints the saved recipes, or one recipe with its proof and its notice. |
| `run <shop> --item <url> --ext` | Runs a recipe. `--ext` is required. |

`run` takes `--at <time>`, `--find <name>`, `--max-total <amount>`, `--allow-repeat`, `--dry-run` and `--stop-at-review`.
A run with no test flag is a buy run. It buys only with `--max-total`, a proven recipe, a readable total at or under the
limit and no order record. Only the flags set a limit or allow a repeat.

A recipe with `direct` never buys. It opens the Shop Pay checkout of one variant, checks the order and stops, and the
person clicks Pay. See [ADR 0081](adr/0081-dg-snipe-stops-at-the-shop-pay-review-page-and-prints-a-notice-before-each-run.md). `run.ts` runs the click recipes and
`shop-pay.ts` the direct ones, with a driver that has no verb that acts on an element. `checks.ts` holds the checks, and
`identity.ts` says if an address belongs to a run. `terms.ts` makes the notice that each run prints first.

A recipe is one JSON file for each shop, in `<data>/snipe/recipes/<shop>.json`. It has the keys `version`, `shop`,
`origins`, `terms`, `signedIn`, `signIn`, `drop`, `pages`, `stopIf` and `review`, and four verbs: `open`, `click`, `fill` and
`check`. Targets are CSS selectors or `getBy` locators. A recipe holds no secret. The skill reference
`plugins/dg/skills/snipe/references/recipe.md` has the format, and `shop-pay.md` there has the format of a `direct` recipe.

`dg snipe run` prints one JSON object. The status is `dry-run-passed`, `dry-run-failed`, `at-review`, `bought`, `unknown`
or `stopped`, and the exit code is 0, 3, 0, 0, 4 and 3. The reasons are in `plugins/dg/skills/snipe/references/run.md`.
A refusal before any request exits 1, and a held run lock exits 2.

The state file `<state>/snipe/state.json` holds `proofs`, one for each shop with the recipe hash, and `orders`, the last
200 order records. An order record has the state `buy-sent`, `bought`, `unknown` or `not-sent`. It is written before the
buy click. Only a `--stop-at-review` run, or a run with no `--max-total`, that reached the review page proves a recipe.

`bun scripts/snipe-fake-shop.ts` serves the fake shop on `127.0.0.1:4173`. It takes `--port`, `--release-in`, `--list`,
`--no-payment`, `--qty`, `--no-confirmation` and `--recipe`, and `GET /__state` prints its counts. The specs call the same
`shopFetch` in process.

Scratch/state tool and bucket directories use mode `0700`; proxy transcripts
use exclusive creation with mode `0600` before any backend starts. On POSIX,
foreign-owned or group/other-writable roots and managed descendants fail closed;
managed descendants also reject symlinks. A configured root may itself be a
symlink only when its ownership, resolved target, and ancestors pass the safety
checks. Choose owned `AI_SCRATCH_DIR` and `AI_STATE_DIR` roots when an existing
root is unsafe; do not change a foreign directory's ownership or permissions.
A scratch or state root, or a managed descendant, with any group or other write
bit (mode `0022` mask) is rejected even when you own it. Only ancestors above
the root may be group- or other-writable, and only with the sticky bit. A
shell `umask` of `0002` or `0000` creates such directories, so create the root
with mode `0700`, or run `chmod go-w` on it.
Windows retains directory/symlink checks but cannot enforce POSIX ownership.

#### Desktop notices

For each desktop notice, use the one shared utility. Do not call `notify-send`, `osascript` or `powershell.exe` for a
notice from other code.

- In TypeScript, call `sendDesktopNotice` from `@dg/common/node`. Make it a dependency that a test can replace, so no
  test shows a real notice.
- For a notice that dg sends on its own, call `sendAutomaticNotice` from `@dg/common/node/notice-switch`. It obeys the off
  switch, and it shows nothing under `NODE_ENV=test`.
- From everything else (skill text, shell, a job), run `dg notify --title <text> --body <text>`.

`sendDesktopNotice` is in `pkg/common/src/node/notice.ts`. It shows a notice with the tool of the platform and never
throws. It returns `sent`, `failed` or `off`.

| Platform | Tool |
| --- | --- |
| Linux | `notify-send` |
| macOS | `osascript` |
| WSL and Windows | `powershell.exe` |

A skill sends a notice only when a person must act or a long run ends, and only from the main loop. The one exception is
`/dg:proto`: the agent that blocks on the pick sends it, also a builder subagent. The skill adds
`|| true`, so a missing tool never stops a step. It writes fixed text: a lock screen can show the notice, and text from
a PR, a page or a file must not reach the command line. When no notice shows, run `dg doctor notify`.

dg sends two notices on its own. Each has fixed text, with no message text and no name:

- **A chat question.** `dg agent progress --state awaiting-input` asks the daemon if the question needs a notice. It does
  when no visible chat page holds the session. The chat page reports `page-visible` and `page-hidden`. A question gets one
  notice. The next message of the agent, or a reply of the human, starts a new question.
- **A daemon crash.** The daemon writes `running.json` in its state folder and removes it when a person, a signal or the
  idle limit asks it to stop. A start that finds the file shows the notice, at most one each hour. The native daemon and
  the Bun daemon use the same code, `dg daemon __crash-notice`. A restart of the computer is not a crash. On Linux, the
  login unit also shows a notice when systemd does not start the daemon again (exit code 3, 69 or 78). Run
  `dg autostart install` once to add this to a login unit from an older version.

To turn off every `dg notify` notice and both automatic notices, or turn them on again:

```sh
dg config set plugins.notify.settings.enabled false
dg config set plugins.notify.settings.enabled true
```

While notices are off, `dg notify` shows nothing, prints `off` and exits 0. It also prints `off` when the platform has
no notice tool, but then it exits 1. The switch does not change `sendDesktopNotice`, so `dg snipe` alerts still show.

#### VCS provider

Run inside a Git checkout with an origin remote and the matching CLI installed
and authenticated: `gh` for GitHub, `glab` for GitLab. Detection recognizes
`github.com` and `gitlab.com`; set `AI_VCS_GITLAB_HOSTS` to a comma-separated
self-hosted GitLab host list or `AI_VCS_PROVIDER=github|gitlab` to select a
provider explicitly. CLI overrides `GH_BIN` and `GLAB_BIN` select executables.

| Subcommand after `dg vcs-provider` | Result or options |
| --- | --- |
| `detect` | Provider/repository JSON; always exits 0, with nulls and a reason when unresolved |
| `capabilities` | Provider capabilities; fails when no provider resolves |
| `auth` | Exit 0 when authenticated, nonzero otherwise; no success output |
| `list-prs` | JSON array; `--limit N`, `--head <branch>`, `--base <branch>` |
| `list-issues` | Open issues as JSON; `--limit N` |
| `view-issue <number>` | One normalized issue |
| `view-pr <number>` | One normalized pull request or merge request |
| `list-threads <number>` | Unresolved review threads |
| `create-pr` | `--title`, `--base`, `--head`, `--body` required; optional `--draft` |
| `merged-pr-for-branch <branch>` | First matching merged request, or JSON null |
| `retarget-pr <number>` | Move a request to `--base <branch>` |
| `ready-pr <number>` | Take a draft request out of draft |
| `merge-state <number>` | GitLab only: MR state, `detailed_merge_status`, approvals, merge train membership and project merge settings |
| `pipeline-status <number>` | GitLab only: MR pipeline at `--sha <sha>`; `--wait <sec>` polls every `--interval <sec>` and exits 124 on timeout |
| `merge-pr <number>` | GitLab only: merge at `--sha <sha>` and remove the source branch; `--squash` or `--no-squash`; never auto-merges |

This command ports the provider library into the compiled CLI. Configure GitLab AI review identities explicitly
with `AI_VCS_GITLAB_REVIEW_BOT`; there is no personal reviewer default.

#### Proxy

`dg proxy <backend> --prompt "<task>"` delegates to one of five external
executables: `codex`, `copilot`, `pi`, `opencode`, or `grok`. The chosen
backend needs its own installation, authentication, and service access. A missing
backend returns installation guidance; the CLI never silently switches backend.
`--list-backends` lists identities without starting one. Use `--prompt-file`
instead of `--prompt` for a saved task, and `--cwd`, `--model`, or `--effort` for
explicit overrides. `--resume <id>` continues a backend session.

`--subagent <name>` reads a persona Markdown file.
`--spec <plan-file-or-directory> --slice <id>` reads the plan's assigned primary
agent. Persona lookup uses `DG_PERSONAS_DIR`, then `DG_AGENTS_DIR`, then the
personal `.claude/agents` directory under the user's home. Resume execution does
not inject a persona again. These helpers ship inside proxy and need no public
spec command.

```bash
dg proxy codex --plan --prompt-file task.md --subagent reviewer
```

`--plan` saves the briefed prompt and prints `{plan, backend, planFile, command}`.
Execute the exact quoted `command` to launch a detached job, then use
`dg bg status <id>` or `list`. `update <id> <context>` queues
context or resumes a completed session; `cancel <id>` stops the owned job.
`run`, `drain`, `kill`, and `prune` are `dg bg` subcommands too. Detached launch needs POSIX `sh`;
native Windows execution still needs validation. Result JSON includes the log path,
exit code, and backend session ID when available. See the
[proxy skill](../plugins/dg/skills/proxy/SKILL.md) for failure and resume handling.
`DG_SKILLS_DIR` relocates the real canonical skill tree for shared resource
lookup; compiled code must not use virtual Bun module paths for external files.

#### Thrash review pipeline

`/dg:thrash` runs these stages in order. Each stage reads the files of the stages before it. The scratch files live in the `thrash` scratch folder.

| Stage | Command or agent | Scratch file written |
| --- | --- | --- |
| checkout | `dg thrash diff` (also `stack`) | `repo` in the plan file (`root`, `headSha`, `source`) |
| diff | `dg thrash diff <target>` | `<slug>.diff`, `<slug>.chunk<id>.annotated.diff`, `<slug>.context.md`, plan file |
| investigate | `dg thrash investigate`, run inside `diff` | `<slug>.chunk<id>.bundle.md` |
| review | `dg:thrash` agent, one per chunk | `<slug>.chunk<id>.findings.md` |
| triage merge | `dg thrash triage --stage merge` | `<slug>.merged.json`, `<slug>.verify.tasks.json`, `<slug>.verify.task.<id>.json` (finding fields, `side`, `class`, `otherPlaces`, `diffPath`, `bundleContextPath`, `verdictPath`) |
| verify | `dg:thrash-verify` agent, one per task | `<slug>.verdict.<id>.json` (optional `otherPlaces` narrows the grouped places) |
| triage apply | `dg thrash triage --stage apply` | `<slug>.verdicts.json`, `<slug>.consolidate.input.json` |
| consolidate | `dg:thrash-consolidate` agent | `<slug>.consolidated.md` (one fenced `json` block) |
| compile | `dg thrash compile` | `<slug>.review.json` |
| post | `dg thrash post` | `<slug>.posted.json` |

`compile` reads its findings from three sources. It uses the first source that exists and parses:

1. The consolidated file, with the consolidate input beside it.
2. The consolidate input.
3. The chunk findings files.

A consolidated file that does not parse, or that has no consolidate input, produces a warning. `compile` then uses the next source.

`post` removes the checkout tree after it finishes. It also removes the tree after `--dry-run`.

`thrash diff` falls back to a diff-only review when `repo.source` is `none`. The review file then carries a limit note.
When `repo.source` is `api`, the checkout holds only the files of the diff. The skill adds `REPO_PARTIAL: yes` to the agent prompts.
`--no-repo` skips the checkout on `diff` and `stack`. The review then runs from the diff only.
The checkout design is in [ADR 0042](adr/0042-thrash-review-checkout.md).

When the verifier rejects a finding, `compile` does not post or count it. The review carries the note `<N> findings rejected on verification.`
The review file keeps each rejected finding in its top-level `rejected` list. A rejected finding still holds the prior thread that it matches.

##### Bundles and limits

Grouping by concern splits the diff into review chunks. The limits come from constants in `pkg/skills-cli/src/thrash`:

| Limit | Value | Rule |
| --- | --- | --- |
| `TINY_DIFF_LINES` | 100 | A diff of 100 changed lines or fewer is one bundle. |
| `BUNDLE_TARGET_LINES` | 400 | Above 100 lines, each concern is one bundle. A larger concern splits at about 400 changed lines per bundle. |
| `MAX_CHUNKS` | 8 | The diff yields 8 bundles at most. The limit of 8 wins over the 400-line target. |
| `VERIFY_TASK_CAP` | 16 | `triage --stage merge` writes 16 verify tasks at most. Findings past the cap stay unverified. |

The investigate budget (`INVESTIGATE_BUDGET_MS`, 60 s) does not stop the import graph step. Only the per-file steps stop when the budget ends.
A chunk `contextPath` names the bundle file `<slug>.chunk<id>.bundle.md`.
The top-level plan `contextPath` names `<slug>.context.md`. The two paths are different files.

##### Consolidator authority

The consolidator can change `title`, `body`, `class`, `otherPlaces`, `changed`, `strengths` and `opportunities`.
It cannot change `tier`, `path`, `line` or `side`. It cannot add a finding.
When the consolidator drops a finding without naming it in `otherPlaces`, `compile` adds the finding back.

#### Meaningful tests

The real-git suite is `pkg/skills-cli/__tests__/meaningful.spec.ts`. It
preserves the ten legacy history/backup/rollback cases and checks CLI status,
plan schemas, literal paths/messages, attribution and inert imports in disposable
repositories with local bare remotes and isolated durable state.
Tests that start a program set `DG_PATH_FENCE` to the temp folder, so a program
refuses a dg folder outside it.

### native/ (the C# front door)

`native/` holds the front door, a NativeAOT program that runs at `dg`. It runs
the hot commands itself and runs `dg-core` (the Bun program) for the rest. See
[ADR 0058](adr/0058-dg-moves-to-c-nativeaot-in-stages.md) and
[Install layout](install.md#install-layout) for what it runs and how a user turns
it off (`DG_FRONT=0` or `front.enabled = false`).

Bun stays the dev toolchain. The extension (`pkg/extension`), the sidecar daemons
and every TypeScript package still build, test and ship with Bun. The .NET SDK
only builds `native/`.

#### Prerequisites

- The .NET SDK 11.0.100. `native/global.json` pins it, rolls forward to the
  latest feature band, and selects the Microsoft.Testing.Platform test runner.
- Bun, to generate two files from the TypeScript sources (below).
- A native toolchain for `dotnet publish`, which compiles ahead of time.
  `dotnet build` and `dotnet test` need none.
  - Linux: `clang` and the zlib development package (`zlib1g-dev` on Debian and
    Ubuntu).
  - macOS: Xcode command line tools (`xcode-select --install`).
  - Windows: Visual Studio Build Tools with the "Desktop development with C++"
    workload.

#### Build and test

Generated files feed the build. Git ignores the route table, the completion tree
and the page files that the daemon embeds. Run these from the repository root, in
this order, then build and test from `native/`:

```bash
bun install --frozen-lockfile
bun pkg/pages/build.ts
bun scripts/daemon-fixtures.ts
bun scripts/native-routes.ts && bun scripts/native-completion.ts
cd native
dotnet build
dotnet test --project tests/Dg.Routing.Tests
```

`bun pkg/pages/build.ts` writes `pkg/pages/dist`. `Dg.Daemon` embeds those six
files, and the build fails with an error that names this command when one is
missing. `bun scripts/daemon-fixtures.ts` writes the daemon golden fixtures under
`pkg/common/fixtures/daemon`, which `Dg.Daemon.Tests` replays; pass `--check` to
compare them without a write, as CI does.

`dotnet build` builds `Dg.slnx`. Run it again after you change a command or the
completion tree, and run both generators first. `dotnet test --project <dir>`
runs one test project. With no `--project`, `dotnet test` runs the whole
solution. The test projects are `Dg.Completion.Tests`, `Dg.Config.Tests`,
`Dg.Core.Tests`, `Dg.Daemon.Tests`, `Dg.Hooks.Tests`, `Dg.Parity.Tests`, `Dg.Phone.Tests`, `Dg.Plugins.Tests` and
`Dg.Routing.Tests`, all under `native/tests/`. The parity tests run the same
fixtures against the Bun program, so they need Bun on `PATH`.

The commands are the same on Linux, macOS and Windows. On Windows, run them in
Git Bash or PowerShell 7; `bun` and `dotnet` take the same arguments.

#### Publish

```bash
cd native
dotnet publish src/Dg.Cli -r <rid> -c Release -p:Version=<version>
```

`<rid>` is `linux-x64`, `linux-arm64`, `osx-x64`, `osx-arm64`, `win-x64` or
`win-arm64`. NativeAOT does not cross-compile across operating systems, so
publish on the platform you target. The binary lands in
`src/Dg.Cli/bin/Release/net11.0/<rid>/publish/dg` (`dg.exe` on Windows).
`-p:Version` sets what `dg --version` prints. A release build is about 9.6 MB.
Run it with `./dg --version`.

The build treats warnings as errors, so a trim or AOT warning (`IL2xxx` or
`IL3xxx`) fails it. `native/bin/`, `native/obj/` and `native/**/publish/` are
git-ignored. Delete them when you finish. Run a published `dg` with `DG_FRONT=0`
to skip the native commands, or place `dg-core` next to it to test the exec path.

#### CI

`native.yml` runs the generators, `dotnet test native/Dg.slnx -c Release` and an
AOT publish on six runners, one for each RID, when a PR changes `native/`. It
uploads the binary as `native-dg-<rid>` for 7 days. The Intel macOS runner is slow,
so the phone and daemon test projects have a job each there, and the other test
projects run one at a time.

### Lean gates

The lean gates keep the program small and fast: size, RAM, latency and skill
tokens. Each has a budget in `scripts/*.json`, `native/budgets/*.json` or
`native/bench/Dg.Bench/budgets/*.json`. [lean-baseline.md](lean-baseline.md) lists the numbers
and the exact command to re-run each gate on your machine. A pull request that
raises a budget needs a `Budget-Increase:` line in its body. One that removes a budget
entry needs a `Budget-Removal: <key> because <reason>` line.

A memory limit is a multiple of 10 MB. Ask the owner before you raise one, then raise it to the
next multiple of 10 MB. The weekly lowering keeps the same steps. Growth limits are not rounded.

### pkg/dg (the dg command)

`dg` routes every command of the three command trees as `dg <command>`.
`resolveRoute` in `pkg/dg/src/flat.ts` derives the routes from the generated
completion trees, so a new command needs no edit in `pkg/dg`. The collision rule
holds the shared names:

- Daemon lifecycle verbs stay under `dg daemon`: `serve`, `status`, `start`,
  `stop`, `restart`, `sessions` and `origin`.
- Agent session verbs stay under `dg agent`: `start`, `send`, `recv`,
  `progress`, `spawn`, `stage`, `close` and `manifest`.
- A bare `dg start` exits 1 and names `dg agent start` and `dg daemon start`.
- `dg skills`, `dg agent` and `dg daemon` also take any command by its full path.
- `dg upgrade` is an alias of `dg update`, and `dg extension` is an alias of `dg install`.

A test fails on any name that two trees share and that no table owns.

```bash
cd pkg/dg
bun run lint   # tsc --noEmit
bun test       # routes, help and parity with the mounted programs
```

### pkg/dg-daemon (chat daemon)

```bash
cd pkg/dg-daemon
bun src/index.ts --help   # run locally
bun run lint              # tsc --noEmit
bun test                  # daemon, store, dispatch and asset tests
bun run build             # bundle to dist/lib and dist/dg-lib-<version>.tar.gz
```

The daemon is loopback-only and capability-gated. Its private record fields
are encrypted at rest: the data key comes from the OS keychain when one is available and from a
file-backed key otherwise, so a machine with no keychain still works. On WSL it
needs **mirrored** networking mode — under NAT the Windows-side browser cannot
reach the loopback port, and the daemon exits with code 3 rather than pretending
to be reachable.

The daemon pins the extension's origin the first time it proves itself with a
valid session token, and refuses every other origin after that. Reloading an
unpacked extension from a new path changes its origin, which would otherwise
lock the daemon out for good. Run `dg daemon origin show` to see what is
pinned and `dg daemon origin clear` to forget it, so the next connecting
extension can pin again. `/start` also caps how many sessions can be active
at once (`DG_MAX_SESSIONS`, default 256), so a runaway local caller cannot
grow the session directory or the in-memory registry without limit.

`/start` answers `extensionLinked: true` when it has pushed the session to an
extension socket. With `"waitForExtension": true` in the body, it answers only
after the extension has connected to the new session, so the first `dg pw --ext`
call finds its peer. The answer is `false` when the extension does not connect
within `DG_EXTENSION_LINK_WAIT_MS` (default 5000). `dg agent start` always asks
for the wait.

The dg state root separates daemon and agent data. On Linux it is
`~/.local/state/dg`; `resolveDgPaths` gives the other OSes. `daemon/` holds `daemon.db`, with
encrypted private fields and plaintext operational metadata.
`agents/` holds session files, staged assets, and a second database,
`memory.db`, that keeps its records in plain text **on purpose**: FTS5
cannot index ciphertext, which is why an agent's memory lives in a separate
database rather than another table in `daemon.db`. Nothing in it is a
secret the daemon's key protects — it holds an agent's own notes, readable
by whoever owns the home directory.

`src/jobs/` is the scheduled-job engine: `runner.ts` ticks every 30s and hands
each due job to the same `dispatch/` executor a chat session uses, and
`parse.ts` reads the job's stdout as one JSON feed item per line. Job rows and
feed items live under one reserved session id, `__scheduler__`, because
`agent_messages.sender_session_id` needs a real session row and the record AAD
is keyed by session id. An enabled job keeps the daemon alive: the idle
predicate in `jobs/idle.ts` counts enabled jobs alongside sessions and open
connections.

A job carries either a fixed interval (`interval_ms`) or a `cron` expression
(`cron_expr`), never both — `scheduled_jobs` enforces that with a `CHECK`
constraint. `jobs/cron.ts` wraps `croner` to validate an expression at `job add` time and to compute the next run from a given instant; `recordJobRun`
calls it instead of adding an interval when the job has a `cron_expr`, and a
failed run still advances `next_run_at` so one bad job cannot spin.

### pkg/dg-agent (agent CLI)

```bash
cd pkg/dg-agent
bun src/index.ts --help   # run locally
bun run lint              # tsc --noEmit
bun test                  # CLI, memory store and agent-to-agent tests
bun run build             # bundle to dist/lib and dist/dg-lib-<version>.tar.gz
```

`pkg/dg-agent` depends on `pkg/dg-daemon` only in its devDependencies. The chat
commands (`recv`, `send`, `progress`, `spawn`, `stage`, `close`, `manifest`)
need a live daemon on the other end of the loopback socket; `memory` does
not — `MemoryStore` opens `agents/memory.db` directly, so every memory verb
works with nothing else running.
When several sessions share one working directory, a chat command resolves its session in this order: `--session`, then the `DG_SESSION_ID` environment variable, then the one session registered for the working directory. A process that launches a child agent sets `DG_SESSION_ID` to the child session id.

`send --to <identity>` queues a message for another agent identity instead of
the human, in a second table (`agent_messages`) rather than a nullable column
on `messages`, so `messages` keeps meaning exactly what it always meant and
`recv` handing an agent only its own inbound rows holds without a filter to
get wrong. `recv` checks the human queue first, then the agent queue; a
sender's own session can never claim its own outbound message back.

The daemon's housekeeping tick prunes `agent_messages` past
`AGENT_MESSAGE_RETENTION_DAYS`, delivered or not, so a message addressed to an
identity that never appears cannot accumulate. It never prunes `messages`:
those rows are the transcript the canvas renders, and a message the human typed
outlives whether an agent ever collected it.

### pkg/common (shared library)

```bash
cd pkg/common
bun run lint   # tsc --noEmit
bun test       # unit tests
```

### pkg/skills-test (smoke tests)

```bash
cd pkg/skills-test
bun run lint   # tsc --noEmit
bun test       # install logic + skill manifests + CLI smoke
```

## CI Overview

| Workflow | Trigger (paths) | Result |
| ------------------- | ------------------------------------------- | --------------------------------------- |
| `ext-blt` | PR: extension, common | required on master |
| `skills-blt` | PR: skills-cli, dg, inbox, ssms, dg-agent, dg-daemon, extension, common, skills, skills-test, bun.lock | required |
| `dg-daemon-blt` | PR: dg-daemon, common | required |
| `dg-agent-blt` | PR: dg-agent, dg-daemon, common | required |
| `native` | PR: native, scripts/native-*, completion | AOT build and tests on six runners |
| `compiled-dg` | every PR | lean gates: size, RAM, latency, skill tokens; see [lean-baseline.md](lean-baseline.md) |
| `release` | push master, no path filter; manual dispatch | one `vX.Y.Z` release: eight compiled `dg` programs and six `dg-front-<rid>` front doors, each with a `.zst` and `.gz` copy, six uncompressed `dg-sqlite-<rid>` SQLite libraries, the `dg-pw-<v>.tar.zst` and `dg-db-<v>.tar.zst` companions, `dg-lib-<v>.tar.gz` and `runtime.json` (for the 6.3 bridge), the demo narration zip, 2 extension zips, both bootstraps, `SHA256SUMS` |
| `release-retry` | dispatch from `release` | reruns the failed jobs of a release that got no runner |

The skills-cli tests inside `skills-blt` run as four shards, `skills-cli (1)` through `skills-cli (4)`.
Each shard and the job that follows it has a 30 minute backstop.
That job passes only after every shard and the other package checks pass.
`blt-gate` still waits on `skills-blt`.

## Branch Protection

PRs to `master` require `ext-blt`, `skills-blt`, `dg-daemon-blt` and
`dg-agent-blt` to pass.

> **Manual step, post-merge.** A repository admin must add the `dg-daemon-blt`
> check to branch protection. Until that is done the workflow runs but cannot
> block a merge, so a broken daemon build would land silently.

## Matched release versions

The extension zip and the compiled `dg` program ship as one matched set.
The `release` workflow stamps one version into every file below and tags the release commit `vX.Y.Z`.
Do not bump a version by hand.

| Artifact | Files the release stamps |
| --------------------- | ----------------------------------------------------------------------------------- |
| `dg-ai-extension` zip | `pkg/extension/package.json` |
| skills commands | `pkg/skills-cli/package.json`, the source of the current version and the release asset names |
| daemon commands | `pkg/dg-daemon/package.json`, `DG_DAEMON_PACKAGE_VERSION` in `src/server/status.ts` |
| agent commands | `pkg/dg-agent/package.json`, `DG_AGENT_PACKAGE_VERSION` in `src/version.ts` |
| plugin manifests | `.claude-plugin/plugin.json`, `plugins/dg/.codex-plugin/plugin.json` |
| lockfile | the workspace versions in `bun.lock` |
| skill tree | the repository itself, tracked in `master` |

`@dg/common` stays at 1.0.0; it is not part of this matched release set.
`dg` reports the stamp of the launcher, and pkg/dg stays at `1.0.0`.

## Releases

Each push to `master` runs `.github/workflows/release.yml`. `scripts/release-version.ts` holds the logic:

- `detect` reads the commits since the last release and prints `mode`, `version` and `previous_tag`.
  `feat` gives a minor bump, `fix` and `perf` give a patch bump, and `!` or `BREAKING CHANGE:` gives a major bump.
  Other types give no release, and the workflow skips.
- `stamp --version X.Y.Z` writes the version into the files above. Every build job stamps first, and the `release` job stamps the same way.
- `changelog` and `notes` write the entry from the same commits. The release page and `CHANGELOG.md` show the same text.

The job graph is `detect`, then the four BLT workflows, then the builds and the smoke runs, then `release`.
Only `release` has `contents: write`. It does the steps below in this order:

1. Check that `origin/master` is still the commit the run started from. If not, it fails and creates no tag.
   If the tag already exists, check that the run's commit produced it. A run for an older commit that computes the same version stops here.
2. Stamp the version, write the changelog entry, and commit as `dg-release <dante+release@detailedghost.com>`.
3. Push the commit and the tag in one `git push --atomic`.
4. Create the release as a draft with every file, then publish it. It is marked Latest only when its version is the highest `vX.Y.Z`.
5. Move the `latest` tag to the release commit, again only for the highest `vX.Y.Z`. This is the only forced push.

To recover from a failed run, run **Release** again from `master`. If the tag exists, the job publishes from the tag.
If a draft exists, the job deletes the draft and uploads again. No step deletes a tag.

GitHub sometimes cancels a job because no hosted runner took it. The `request-retry` job then starts
`release-retry`, which reruns the failed jobs. `scripts/release-retry.ts` reruns only when all of these are true:

- Each job that did not succeed or skip has no runner, no steps and the "not acquired by Runner" annotation.
- The run failed. A run that a person canceled does not count.
- The run is below attempt 3.
- `master` is still at the run's commit, and no other `release` run is active.

To see the decision without a rerun:
`GITHUB_REPOSITORY=detailedghost/dg-ai GITHUB_TOKEN="$(gh auth token)" bun scripts/release-retry.ts --run <id> --attempt <n> --dry-run`.

The release builds one compiled `dg` program for each of the eight platform keys, the bundle tarball and `runtime.json`
for the 6.3 bridge, the extension zips and the narration assets.
A smoke job runs each compiled program on its own platform and checks `dg --version`. It also checks that a compiled
`dg` started under an old name exits 1 with the removal notice.

`dg install` refreshes the program and the extension zip from one release in one pass, skipping any part that is already current.

## Manual post-merge cutover

After each wave merges, refresh the plugin and install the published matched
release (`dg install`, or `dg install --cli-only`). Smoke the
migrated commands from outside the checkout with installed skill resources and
without legacy helpers on PATH. Only then manually update personal shims and
references and remove duplicate local skill copies.

The migration does not edit legacy files, personal settings, permission rules,
or installed plugin caches. Review narrow host command permissions separately;
retain existing approval semantics, including separate approval for `pw code`.
Do not broadly allowlist the binary to bypass those prompts. Later-wave public
commands and their skills remain separate dependencies until their ports land.

Wave 3 adds `worktree`, `spec`, `sdlc`, `assign`, `monolith`, `spring-break`,
and `polish`. Set `DG_PROSE_CHECK_CMD` to run a prose check on PR bodies from
`polish`; leave it unset to skip. After the merge, smoke `scaffold`, `validate`,
and `monolith` from outside the checkout with the installed plugin tree.

Wave 4 adds `jot`, `bg`, `cls`, `stat`, `sniff`, `nope`, `find-work`, and
`doctor`. The CLI commands are `dg jot`, `dg bg`,
`dg sniff`, and `dg doctor`; `cls`, `stat`, `nope`, and
`find-work` are instruction-only. After the merge, smoke `jot`, `bg`, `sniff`,
and `doctor` from outside the checkout with the installed plugin tree.
Run `dg doctor` after an install or upgrade to check every command.
On a terminal, `dg doctor` opens an interactive list. Failures come
first, then warnings. Checks that share one fix merge into one row, all
missing allow rules merge into one row, and info and passed checks fold into
one row each. Keys: ↑/↓ move, → shows the items in a row, ← hides them, Enter
offers the row's fix, and q quits. Enter runs a fix only after `y`, and only
when the fix is a plain `dg` command, or the allow-rules
row, which adds the rules to `permissions.allow` in `~/.claude/settings.json`
and keeps every other rule. Any other fix is shown for you to run. After a
fix, the checks run again. `--plain` prints the old text report, and `--json`
and any non-terminal output do not change.

Wave 5 adds `db`, `erd`, `eli5`, `ticket`, and `test-live`. The CLI
commands are `dg db`, `dg erd`, and `dg test-live`;
`eli5` and `ticket` are instruction-only. `test-live` is GitHub only and
has no GitLab port. After the merge, smoke `db`, `erd`, and `test-live`
from outside the checkout with the installed plugin tree.

Wave 6 adds `pw`. The CLI commands are `dg pw` and `dg pw-code`.
`doctor pw` reports the browser in one line and `doctor pw-code` warns when an
allow rule covers `pw-code`. Smoke only with `PW_E2E=1`, never on a shared desktop.

Blood Browser has two real-program specs, `pkg/skills-cli/__tests__/pw/e2e/blood-session.spec.ts` and
`blood-fallback.spec.ts`. They run only when `BLOOD_E2E=1`, `DG_BLOOD_BROWSER` names the program, and its SHA-256
is the pin in `blood-rig.ts` (version `0.1.1`,
`6cd83be6e387386ed6bb9106ce8cf79604e10cb27baed76771a5b1b610de897b`). Otherwise they skip, and a skipped run is not a result.
The test preload sets `DG_PW_BLOOD=0`, so the default run never starts Blood Browser. Run a spec
only with this sandbox command, as one line. `WT` is the absolute path of the work tree (with `bun install`
done), and `<spec file>` is the path of the spec below `pkg/skills-cli`. Use `127.0.0.1` fixture addresses only,
never run an installer of Blood Browser, and never start the program outside the sandbox:

```sh
WT=<work tree>; B="$(dg stash --state --global adhoc blood-browser)"; CR="$(ls -d "$HOME"/.cache/ms-playwright/chromium-*/chrome-linux64 | sort -V | tail -1)"; bwrap --die-with-parent --unshare-pid --unshare-ipc --unshare-uts --unshare-net --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib /lib64 --symlink usr/bin /bin --symlink usr/bin /sbin --ro-bind /etc/ssl /etc/ssl --ro-bind /etc/fonts /etc/fonts --ro-bind /etc/ld.so.cache /etc/ld.so.cache --proc /proc --dev /dev --tmpfs /tmp --tmpfs /run --tmpfs /opt --tmpfs "$HOME" --dir "$HOME/h" --setenv HOME "$HOME/h" --ro-bind "$B/download" "$HOME/dl" --ro-bind "$CR" /opt/cr --symlink /opt/cr/chrome /opt/chromium --ro-bind "$WT" "$WT" --ro-bind "$HOME/.bun/bin/bun" /opt/bun --setenv PATH /opt:/usr/bin --setenv BLOOD_E2E 1 --setenv DG_BLOOD_BROWSER "$HOME/dl/v0.1.1/blood-browser" --chdir "$WT/pkg/skills-cli" bun test <spec file>
```

The legacy `viz`, `review`, and `lineage` skills are retired, not ported.
Delete their local copies at the manual cutover. The legacy `clockout` skill
is replaced by `/dg:clockout`.

## Cross-package integration checklist

Some criteria no single package's tests can observe, because they need a real
browser and a real daemon at the same time. Run these by hand on WSL in
mirrored mode, or through a browser harness:

- [ ] With the daemon running and the extension loaded, a message typed in the
  chat page reaches a blocked `recv`.
- [ ] An agent reply from `send` renders in that session's node.
- [ ] A `$` command published by `manifest` runs from the composer without
  waking the agent.
- [ ] A file passed to `stage` renders in the transcript from a blob URL.
- [ ] Killing the daemon mid-conversation leaves the page in a
  `daemon-not-running` state, and restarting it recovers without a reload.

These are listed rather than faked as `depends_on` edges: an edge only sequences
work, it does not make a criterion observable.

## Inbox integration

@dg/inbox exposes main(argv, runtime), provider types/classes, and public-output
redaction. dg inbox supplies encrypted profile/cache hooks and an
authenticated request-ID/session-bound Proton relay through the CliClient in @dg/common/node.
The extension retains session headers in a Proton-only MAIN observer and executes
fixed operations; browser response metadata goes directly back to CLI JSON.
Graph requests use `Prefer: IdType="ImmutableId"` so moves preserve the IDs used
by subsequent read-state updates. See [Microsoft's immutable ID guidance](https://learn.microsoft.com/en-us/graph/outlook-immutable-id).

Workspaces/config live under DG_HOME/inbox, with explicit overrides. Async page
generators stop requesting pages when consumers return. The --workers option
controls bounded asynchronous file writes, not thread workers; source-relative
worker module URLs are unnecessary in bundled releases. Failed writes drain
and prevent a successful incomplete status index.

Profile/cache schema10 records use the daemon's existing encryption envelope/key.
The raw conversation archive is ignored local context and must remain unpublished.
Run bun test and bun run lint in pkg/inbox, then the inbox-cli and inbox-skill
integration suites. Smoke the installed dg from an unrelated cwd
with fixture datasets. See [provider setup](../plugins/dg/skills/inbox-cleanup/references/providers.md).

## Credential store

dg daemon keeps secrets in their own SQLite file,
`<dg home>/daemon/credentials.db` (mode 0600, in the 0700 `daemon/` directory).
`CredentialStore` (`pkg/dg-daemon/src/store/credentials-store.ts`) owns it with
its own schema steps. The file has its own data key in its own `crypto_meta`
table. The same key-encryption key as `daemon.db` (OS keychain or key file)
wraps it. A copied `daemon.db` alone never unlocks a credential, and
`daemon.db`'s schema stays unchanged.

The value goes only into the encrypted columns. Its AAD binds the table, the
column and the name, so a ciphertext copied to another name does not decrypt.
`meta_json` holds non-secret metadata in plain text. The store rejects meta
with a key named like `value`, `secret`, `token` or `password`.

Name credentials `<consumer>/<provider>[/<qualifier>]`, for example
`bot/datadog` or `bot/relay/dev`. The store checks only
the character set (`[a-z0-9][a-z0-9._/-]{0,127}`), so each package picks its
own consumer prefix. `CredentialMeta` types the reserved optional fields
`provider`, `site`, `scopes`, `expiresAt`, `createdBy` and `note`; other keys
take any non-secret JSON.

Only dg daemon opens `credentials.db`. Callers send the
`cli-credentials-request` frame over the loopback daemon, and three callers
may read; a background service sends the frame or calls the HTTP route:

| Caller | Authenticates with | May do |
| --- | --- | --- |
| A dg session (`dg`, agents) | Session token on `/cli` | `set`, `get`, `list`, `delete`, `grant`, `revoke`, `grant-list`, `approval-sign`, `approval-verify` |
| A background service | Service grant token, in the frame or in the `POST /service-api/v1/credentials` headers | `get` and `list` under `<prefix>/` |
| The paired extension | Its chat socket handshake | `get` and `list` under `extension/` |

A scoped caller gets the same "not allowed" error for any other operation or
name, so it cannot learn whether a name exists. Only a `get` reply carries a
value. The daemon never logs a value or a token.

`approval-sign` and `approval-verify` work for a session only. Each takes a
`purpose` (`approval` or `statcache`) and the signed `fields` as strings with no
NUL byte (7 fields for `approval`, 3 for `statcache`). The daemon puts the
domain string of the purpose in front, computes HMAC-SHA256 with the sealed
credential `dg/plugin-approval-key`, and answers with the MAC in hex or a
boolean from a constant-time compare. The first sign creates the key. A verify
never creates it. No operation returns the key: `get`, `set`, `intake` and
`exec` refuse that name, a grant cannot read it, and `list` shows only its name.
The prefix `dg` is reserved for dg tools, so no job can take it.

```bash
printf %s "$SECRET" | dg credentials set consumer/provider --meta provider=example --meta expiresAt=2030-01-01T00:00:00Z
dg credentials list
dg credentials delete consumer/provider
dg credentials grant consumer
dg credentials revoke consumer
```

`set` reads the value from stdin, or from a hidden prompt on a TTY. `list`
prints names, metadata and grants, and flags entries that expired or expire
within 14 days. No command prints a value or a token.

`grant <prefix>` makes a random 32-byte service token. The daemon keeps only
its SHA-256 in `credential_grants` and writes the token to
`<dg home>/grants/<prefix>.token` (mode 0600, directory 0700). Running `grant`
again rotates the token. `revoke` deletes the grant and the file. The daemon
compares token hashes in constant time and records `last_used_at`. It
writes `last_used_at` at most once an hour per grant, so a frequent caller,
such as the phone listener's 5-second key watch, does not write the database
each time.

The extension client is `pkg/extension/lib/background/credentials.ts`
(`getExtensionCredential`, `listExtensionCredentials`). It takes the chat
socket after its handshake. No extension UI uses it yet.

### Using the credential store from another package

`createCredentialClient` in `@dg/common/node` wraps the frame.
`resolveCredential` returns the stored value, else the first non-empty
environment variable you name, and reports its `source`. A package can move
from `.env` to the store one secret at a time. A background service without
a dg session runs `dg credentials grant <consumer>` once, then passes
`grant`:

```ts
import { createCredentialClient, resolveDgPaths } from "@dg/common/node";

const credentials = createCredentialClient({ paths: resolveDgPaths(), grant: { prefix: "consumer" } });
const apiKey = await credentials.resolveCredential("consumer/provider", { env: ["PROVIDER_API_KEY"] });
credentials.close();
```

A background service can also use the HTTP route
`POST /service-api/v1/credentials` with `fetch` and no dg code. See
[Service API v1](service-api.md).

Leave out `grant` to authenticate with the dg session for the working
directory (or pass `session`). If dg daemon is not running, the client fails
with `dg daemon is not running; start it with dg agent start`.
`resolveCredential` uses an environment variable in that case when one is
set.

Run `bun test` and `bun run lint` in `pkg/skills-test`, including release trigger
and binary distribution contracts. Run `bun run test:all` at the root. Refresh
`bun.lock` with `bun install`, then verify `bun install --frozen-lockfile`.

## Review attribution

The review caller puts fresh JSON in `THRASH_EXECUTION_CONTEXT`: `origin`, `backend`, optional `model`, and
`modelSource` (`requested`, `configured`, or `default`). These model fields describe the orchestrator,
not the reviewer. A caller that starts a review for each attempt sets fresh JSON for each attempt.

The thrash helper owns the compiled review contract. It reads the
`THRASH_EXECUTION_CONTEXT` JSON above and needs a helper version that understands
`origin` and `modelSource`; older helpers ignore the variable. The skill's
`references/attribution.md` describes the helper `attribute` command.
Each successful chunk gets its own backend/model evidence. Native worker configuration,
requested aliases, resolved runtime IDs, CLI defaults, and unknown models stay distinct.
A proxy persona does not select a model. Distinct worker backends/models remain in the
compiled artifact and public label; the parent model is not substituted.

Public bodies, previews, tallies, and compile/post JSON show `Automatic (daemon)`,
`Automatic (CI)` (origin `action`, set by a GitHub Actions or GitLab CI runner) or `Manual (CLI)`
and reviewer models. No private runtime fields belong in public metadata.
The helper freezes origin in a unique diff plan and does not trust review contents for
attribution. It preserves verdicts, dedupe, partial coverage, gates, and provider fallback.
Ship the helper and the skill instructions together with the runner change; old
helpers do not consume the new context.
