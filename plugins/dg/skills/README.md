# DeeGee skills

This canonical skill tree serves the Codex and Claude Code plugins.
`mise run install:skills` (or `dg install --skills-only`) copies every
folder containing `SKILL.md` plus its supporting files, without installing
binaries. The skills-root README itself is not installed.

| Skill | Description |
| --- | --- |
| `demo/` | Guided browser demos with optional setup and video recording; plays in a local browser by default, through the extension with `--ext` |
| `proto/` | Compare app-native UI approaches on a live page |
| `verify/` | Review a finished change round by round and record a verdict per round |
| `chat/` | Live chat on a local page that the dg daemon serves; the extension pairs with each session on its own |
| `inbox-cleanup/` | Review Proton Mail, Gmail, or Outlook cleanup with redacted feedback |
| `google-sms-cleanup/` | Review Messages for Web without deletion or unapproved sends |
| `adr/` | Write a paired ADR and agent decision, or answer from the ADRs at a reading level (`dg adr`) |
| `agent-seed/` | Set up `.agents/`, a lean `AGENTS.md`, `CLAUDE.md` as `@AGENTS.md`, and the `docs/` rule files |
| `clipboard-img/` | Capture a clipboard PNG through the compiled clipboard-image command |
| `grill-me/` | Resolve a design through a structured interview |
| `hook-comment-disable/` | Disable the American-English hook for one session with explicit approval |
| `hunt/` | Gather evidence and diagnose a codebase bug |
| `jobs/` | List and control the dg daemon and its jobs |
| `kick/` | Plan and park a deferred spec bundle |
| `overwatch/` | Track parallel sessions on a local board that the dg daemon serves; `--ext` opens it in the paired browser |
| `phone/` | Private encrypted chat with one or more other agents over Nostr |
| `pickup/` | Resume a parked spec bundle |
| `prd/` | Prepare a spec bundle for handoff |
| `proxy/` | Delegate to codex, copilot, pi, opencode, or grok |
| `land/` | Review a ready PR with local review rounds and get CI green, then stop for your review; merge only on your answer or with `--auto` |
| `pushup/` | Push a branch, open its PR, and group the PR in the browser |
| `refactor/` | Find architectural improvements, verify each candidate against the code, and discuss a chosen approach |
| `rename-session/` | Suggest or apply a session name |
| `standard-code/` | Apply the coding standard, one reference per language; the project's lint config wins |
| `standard-test/` | Apply portable rules for meaningful tests |
| `stash/` | Resolve scratch, state, current-worktree, or main-worktree artifact paths |
| `walk/` | Resolve open questions one at a time |
| `wayfinder/` | Map large work into decision tickets |
| `what-changed/` | Draft release notes from tags, requests, and commits |
| `worktree/` | Create, list, remove, and prune git worktrees for agent workflows |
| `spec/` | Plan or execute a durable feature spec bundle |
| `sdlc/` | Run a feature brief through slice waves to a draft PR |
| `assign/` | Pick the best-fit engineering agent for work or spec slices |
| `monolith/` | Consolidate a codebase's vocabulary into `.agents/monolith.md` |
| `spring-break/` | Consolidate `.agents/school/` into topic clusters and trim the agent context files |
| `review-loop/` | Loop an antagonistic review over a branch and address findings |
| `polish/` | Clean up a diff for quality, then apply the fixes |
| `pw/` | Drive a browser with `dg pw`, and open PR or URL tab batches with `pw batch-open` and `pw --ext launch`; `pw-code` always needs approval |
| `jot/` | Save a short note or a session handoff (`dg jot`) |
| `bg/` | Run a task in the background and track the jobs (`dg bg`) |
| `cls/` | Close out a git worktree and return to the main repo |
| `clockout/` | Plan, apply, verify and submit a weekly Clockify timesheet from Outlook and GitHub evidence (`dg clockout`) |
| `stat/` | Show this session's in-flight work, status, and ETA in one table |
| `sniff/` | Inventory what an app needs before it can run (`dg sniff`) |
| `snipe/` | Buy an item at a timed drop from a saved shop recipe, under a price limit (`dg snipe`) |
| `nope/` | Reset to the correct file-search defaults and record a feedback note |
| `find-work/` | Find actionable work and run each item in a parallel worktree |
| `doctor/` | Check what the dg skills need and walk through fixes (`dg doctor`) |
| `update/` | Update every dg part to the newest release (`dg update`) |
| `bot-commit-email/` | Git commit and review email for every bot (`dante+<botname>@detailedghost.com`) |
| `db/` | Query PostgreSQL and Snowflake with read-safe defaults (`dg db`) |
| `eli5/` | Explain a concept, file, error, or codebase as if the reader is five |
| `format/` | Copy Markdown as tidy Markdown, Teams rich text, or Slack text (`dg format`) |
| `runbook/` | Write a feature runbook and `INDEX.md`; sync to a `urlSink` such as Confluence |
| `standup/` | Draft a daily standup from GitHub commits, open PRs, the Outlook calendar, and Jira |
| `erd/` | Generate an architecture map or any Mermaid diagram as Markdown or HTML |
| `test-live/` | Deploy the current branch, wait for it to go live, then drop the temp commits (`dg test-live`) |
| `thrash/` | Tiered PR and MR review from a code checkout, with a verify stage before the verdict (`dg thrash`) |
| `ticket/` | File a Jira ticket from the registered project, assignee, sprint, and issue types |

## Structure

```text
skills/
  adr/
  agent-seed/
  chat/
  clipboard-img/
  demo/
  google-sms-cleanup/
  grill-me/
  hook-comment-disable/
  hunt/
  inbox-cleanup/
  jobs/
  kick/
  land/
  overwatch/
  phone/
  pickup/
  prd/
  proto/
  verify/
  proxy/
  pushup/
  refactor/
  rename-session/
  standard-code/
  standard-test/
  stash/
  walk/
  wayfinder/
  what-changed/
  worktree/
  spec/
  sdlc/
  assign/
  monolith/
  spring-break/
  review-loop/
  polish/
  pw/
  jot/
  bg/
  cls/
  stat/
  sniff/
  snipe/
  nope/
  find-work/
  doctor/
  update/
  bot-commit-email/
  db/
  eli5/
  erd/
  test-live/
  ticket/
```

Each folder contains `SKILL.md` and may include `references/`, scripts, or other
supporting assets. Cross-skill references are relative to this tree. The CLI
implementation lives in [`pkg/skills-cli/`](../../../pkg/skills-cli/README.md).
`DG_SKILLS_DIR` can select a relocated real skill tree for CLI resource lookup.

## Runtime requirements

The extension, the `dg` program, and both plugin manifests share
one version and one `vX.Y.Z` release. `dg` is the only program the installer
writes. `chat/` runs `dg agent`, which starts the dg daemon. Skill
instructions check the installed binary once and call `dg` from PATH, or the
launcher path the block names. When `dg` does not know a command the skill
names, the block prints `run dg upgrade`.

`dg install --cli-only` skips only the extension. A CLI-only install has every command, including the dg daemon.
No skill declares `requires: [extension]`. `pw`, `proto`, `demo`, `chat` and `overwatch` run locally by default,
and `--ext` requires the extension (`pw launch` always needs it), which pairs with each session on its own.
`chat`, `overwatch`, live inbox profiles and `jobs` use the dg daemon, which a CLI-only install already has.
Google SMS cleanup needs Messages for Web through the host's browser tools. Instructions that refer to
later-wave skills still need those skills separately until their ports ship.

Stash supports scratch, state, current-worktree, and main-worktree scopes.
Clipboard capture needs WSL's `wslpath` and `powershell.exe`, Wayland's `wl-paste`,
or X11's `xclip`. Proxy needs the selected backend installed and authenticated;
its packaged persona and background helpers work without public spec/bg commands.
Set `DG_PERSONAS_DIR` or `DG_AGENTS_DIR` for persona files; otherwise proxy uses the
personas packaged in `agents/`. Detached launch needs
POSIX `sh`. The provider helper needs Git and authenticated `gh` or `glab`;
`vcs-provider` is a CLI command, not a separate skill. See the
[command reference](../../../docs/DEVELOPER.md#wave-2a-cli-commands) for its full
inventory and configuration.

Maintainers follow the [post-merge cutover](../../../docs/DEVELOPER.md#manual-post-merge-cutover) steps after each wave.
