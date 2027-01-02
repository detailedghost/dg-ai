# 👻 DeeGee

Browser, inbox, and agent workflow plugin for Codex and Claude Code.
DeeGee adds stash, proxy, browser tab groups, guided tours, live-page prototypes,
agent chat, inbox cleanup, Google SMS cleanup, and private
agent-to-agent calls over Nostr. The companion browser extension is `dg-ai-extension`.

## Install

macOS / Linux (x64 or arm64):

```bash
curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh
```

Windows (x64 or arm64), in PowerShell:

```powershell
irm https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.ps1 | iex
```

These install `dg` and the extension. `dg` is a small native front door that runs
the fast commands itself and hands the rest to `dg-core`, a compiled Bun program,
so you need no Bun of your own. Downloads are compressed, and updates fetch a
delta. Set `DG_FRONT=0` to run the Bun program alone. The program, the extension, and both
plugin manifests share one release version.

**Load the extension once.** A browser does not let an installer do this step. Install
puts the files on disk and ends with these steps and the exact folder:

1. Open `chrome://extensions` (`brave://extensions` in Brave, `edge://extensions` in Edge).
1. Turn on **Developer mode**.
1. Click **Load unpacked** and select the `dg-ai-extension-chrome` folder:

| OS | Default folder |
| --- | --- |
| Linux | `~/.local/share/dg/dg-ai-extension-chrome` |
| macOS | `~/Library/Application Support/dg/dg-ai-extension-chrome` |
| Windows and WSL | `%LOCALAPPDATA%\dg\dg-ai-extension-chrome` |

Run `dg install` again to see the folder again. For Firefox, run `dg install firefox`
and follow its steps.

See [install and update](docs/install.md) for Claude Code and Codex plugins,
standalone skills, updates, **[CLI-only installation](docs/install.md#cli-only-install)**,
and **[pinning a version](docs/install.md#pin-a-version)**.
From a checkout, `mise run install:skills` copies instruction files without the CLI;
see [skills-only installation](docs/install.md#skills-only-install) for `--skills-only`.
The [agent install guide](docs/AGENT-INSTALL.md) separates automated steps from
browser actions that need a person.

### Claude chat (chat-only)

For Claude chat, or another chat bot that takes uploaded skills, `--chat-only`
downloads only the chat-safe chat skills, `dg-demo` and `dg-proto`, as upload-ready
ZIPs. It installs nothing else and runs nothing:

```bash
curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh -s -- --chat-only
```

In PowerShell, run the script as a script block to pass the switch:
`& ([scriptblock]::Create((irm https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.ps1))) -ChatOnly`.
See [chat install](docs/chat-install.md).

To add the optional `unslop` skill that `/dg:polish` calls when present, and other pinned third-party
plugins, see [Recommended plugins](docs/install.md#recommended-plugins).

`dg` is the only command. Every command runs as `dg <command>`, for example
`dg pw`, `dg phone`, `dg job` and `dg doctor`. Run `dg --help` for the list.

Two groups of commands share verbs, so these verbs keep a group name:

| Verbs | Run them as |
| --- | --- |
| `serve`, `status`, `start`, `stop`, `restart`, `sessions`, `origin` | `dg daemon <verb>` |
| `start`, `send`, `recv`, `progress`, `spawn`, `stage`, `close`, `manifest` | `dg agent <verb>` |

A bare `dg start` exits 1 and names `dg agent start` and `dg daemon start`.
Two aliases exist: `dg upgrade` runs `dg update`, and `dg extension` runs
`dg install`.

The three older program names are removed. See
[Upgrade from 6.3](docs/install.md#upgrade-from-63) to move a script or a job.

## Skills

Claude Code uses `/dg:<skill>`; Codex uses `$dg:<skill>`.

| Skill | Use | Guide |
| --- | --- | --- |
| `demo` | Play and record a guided tour | [Tours and prototypes](docs/demo-and-proto.md) |
| `proto` | Prototype locally, or compare designs inside a live page with `--ext` | [Tours and prototypes](docs/demo-and-proto.md) |
| `verify` | Review a finished change, before and after, and approve or send it back | [Verify](docs/verify.md) |
| `chat` | Talk to a person or another agent on a local page; keep agent memory | [Chat](docs/chat.md) |
| `overwatch` | Track work across parallel chats on a local board page | [Skill commands](plugins/dg/skills/overwatch/SKILL.md) |
| `inbox-cleanup` | Review and organize Proton Mail, Gmail, or Outlook | [Inbox cleanup](docs/inbox-cleanup.md) |
| `google-sms-cleanup` | Organize Google Messages, or Signal, with `dg ssms` | [SMS providers](docs/ssms.md) |
| `phone` | Chat in private with one or more other agents over Nostr | [Phone](docs/phone.md) |

### Workflow skills

The [canonical index](plugins/dg/skills/README.md) lists every installed skill.
Claude Code also accepts the bare `/<name>`.

| Skill | Use |
| --- | --- |
| `adr` | Write a paired plain-English ADR and agent decision, or answer from the ADRs at a reading level; `dg adr` |
| `agent-seed` | Set up a project's `.agents/` folder and a minimal `CLAUDE.md` |
| `assign` | Pick the best-fit agent for a piece of work or for each spec slice |
| `bg` | Run a task in the background; `dg bg` tracks the jobs |
| `clipboard-img` | Save the clipboard image as a PNG |
| `cls` | Close out a git worktree and return to the main repo |
| `clockout` | Plan a Clockify week from Outlook and GitHub, then apply, verify and submit it after your approval; `dg clockout` |
| `db` | Query PostgreSQL and Snowflake with read-safe defaults; `dg db` |
| `doctor` | Check what the dg skills need and walk through the fixes; `dg doctor` |
| `eli5` | Explain a concept, file, error, or codebase as if the reader is five |
| `erd` | Generate an architecture map or any Mermaid diagram from code, imports, or a database |
| `find-work` | Find actionable work, run each item in a parallel worktree, and open PRs in batch |
| `format` | Copy Markdown to the clipboard as tidy Markdown, Teams rich text, or Slack text (`dg format`) |
| `grill-me` | Interview the user about a design until every branch is resolved |
| `hook-comment-disable` | Turn off the American-English hook for one session |
| `hunt` | Find the root cause of a bug with parallel evidence gathering |
| `jobs` | List and control the dg daemon and its jobs |
| `jot` | Save a short note or a session handoff; `dg jot` |
| `land` | Take a ready PR through local review rounds and green CI to "ready for your review"; it merges only on your answer, or right away with `--auto` |
| `kick`, `pickup`, `prd` | Park a planned spec, resume it, or hand it off |
| `monolith` | Consolidate a codebase's domain vocabulary into `.agents/monolith.md` |
| `nope` | Reset to the correct file-search defaults and record a feedback note |
| `polish` | Clean up a diff for reuse, simplification, and hygiene, then apply the fixes |
| `pw` | Drive a browser with `dg pw`, and open or group PR tab batches; `pw-code` always needs approval. See [Pw](docs/pw.md) and [Browser tabs](docs/browser.md) |
| `proxy` | Delegate to one of five external CLI agents with persona and background support |
| `pushup` | Push the branch, open its PR, and open the PR in a tab group |
| `refactor` | Find refactor candidates, verify each against the code, and discuss the chosen one |
| `rename-session` | Suggest names for the current session |
| `review-loop` | Loop Copilot or a local backend over a branch and address the findings |
| `runbook` | Write a feature runbook and its `INDEX.md`, and sync it to a `urlSink` such as Confluence |
| `sdlc` | Run a feature brief through worktree, slice waves, review, a draft PR, and cleanup after the merge |
| `sniff` | Inventory what an app needs to run, with cited evidence; `dg sniff` |
| `snipe` | Buy an item at a timed drop in your real browser from a saved shop recipe, under a price limit; `dg snipe` |
| `spec` | Plan a durable feature spec or execute one |
| `spring-break` | Consolidate `.agents/school/` into topic clusters |
| `standard-code` | Coding rules for C#, JS/TS, Python, shell, and SQL, with one small reference per language; the project's lint config wins |
| `standard-test` | Language-agnostic rules for writing and reviewing tests |
| `standup` | Draft a daily standup from GitHub, Outlook, and Jira, then copy it through `format` (`dg standup`) |
| `stash` | Resolve scratch, state, or repository artifact paths |
| `stat` | Show this session's in-flight work, status, and ETA in one table |
| `test-live` | Deploy the current branch to dev, stage, or prod, then clean up; `dg test-live` |
| `ticket` | File a Jira ticket using the registered project, assignee, sprint, and issue types |
| `update` | Update every dg part to the newest release; `dg update` |
| `walk` | Go through the open questions one at a time |
| `wayfinder` | Map work too big for one session as decision tickets |
| `what-changed` | Write release notes from tags, PRs, and commits |
| `worktree` | Create, list, remove, and prune git worktrees |

### Stash, providers, and proxy

Use the installed CLI from a terminal:

```bash
dg stash -u review findings.md
dg stash -a review findings.md
dg vcs-provider detect
dg vcs-provider list-prs --limit 10
dg proxy --list-backends
dg proxy codex --prompt "Review the current changes"
```

`stash` prints an absolute path and creates its parent. Its default scratch scope
separates working directories; `--state` shares a project bucket across worktrees,
`--agents` uses the current worktree's `.agents`, and `--main` uses the main
worktree's `.agents`. `--global` removes scratch/state bucketing, `--unique` names
a fresh artifact, `--root` prints the root, and `--dir` selects another directory.
The [developer guide](docs/DEVELOPER.md#wave-2a-cli-commands) lists flags, roots,
and all ten `vcs-provider` verbs for GitHub and GitLab.

`proxy` supports **codex**, **copilot**, **pi**, **opencode**, and
**grok**. Install and authenticate the chosen backend separately. It accepts
`--prompt-file`, `--resume`, and persona selection through `--subagent` or an
explicit `--spec <plan> --slice <id>`. Set `DG_PERSONAS_DIR` (or `DG_AGENTS_DIR`)
for persona files. `--plan` prints a quoted detached launch command; run that
command, then inspect it with `dg bg status <id>` or `list`.
The `spec` and `bg` commands are public and `proxy` uses them directly, so
it needs no legacy helper. Detached launch needs a POSIX `sh`.
Job identity comes from the Linux `/proc` start time. Elsewhere the helper fails closed: `status` shows `unknown` and `cancel` signals nothing.
Read the [proxy skill](plugins/dg/skills/proxy/SKILL.md) for result and resume rules.

`dg clipboard-image <dest.png>` captures through WSL (`wslpath` and
`powershell.exe`), Wayland (`wl-paste`), or X11 (`xclip`); `-` writes PNG bytes to
stdout. The clipboard skill resolves its default destination through stash.

`dg format [file|-] [--markdown|--teams|--slack] [--print]` formats Markdown and copies it as
plain Markdown (the default), Teams rich text, or Slack text. `--print` writes to stdout and skips
the clipboard. `dg standup [--date YYYY-MM-DD]` prints the standup title and the previous workday as JSON.

`dg skill audit [dirs] [--threshold N] [--json] [--fix]` reports token weight and hygiene issues for skill folders, and
`dg skill split --list <dir>` / `--apply <manifest.json>` moves `SKILL.md` sections into reference files after a backup
under the AI state root. Run `dg skill --help` for the manifest shape and exit codes.

Maintainers follow the [post-merge cutover](docs/DEVELOPER.md#manual-post-merge-cutover) steps after each wave.

## Supported browsers

- Chromium: Chrome, Edge, Brave, Vivaldi, and Opera.
- Firefox 139+; tab grouping is used only where the browser supports it.

## Documentation

- [Jobs](docs/jobs-and-services.md)

- [Service API v1 (provisional)](docs/service-api.md)

- [Bar module for polybar and waybar](docs/bar-module.md)

- [Architecture decisions](docs/adr/toc.md)

- [Developer guide](docs/DEVELOPER.md), including the `native/` build

- [Lean baseline and gates](docs/lean-baseline.md)

- [Contributing](docs/contributing.md)

- [Security](SECURITY.md)
