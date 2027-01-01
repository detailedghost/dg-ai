# Hooks

`dg hooks` runs small checks around tool calls in Claude, Codex, and
opencode. Every hook is off by default. `dg hooks enable` writes an entry
into the tool's own settings, and `disable` removes it.
[ADR 0026](adr/0026-opt-in-hooks.md) records why.

```sh
dg hooks list
dg hooks status
dg hooks enable spelling --set locale=en-GB
dg hooks disable spelling
dg hooks disable --all
```

Changes take effect in new sessions. Pass `--runtime claude|codex|opencode` to
pick a runtime. Without it, the command picks every runtime whose config folder
exists.

## Hook manifest

| Id | Event | Tools | Runtimes | What it does |
| --- | --- | --- | --- | --- |
| `spelling` | PostToolUse | Edit, Write, MultiEdit | `claude`, `codex`, `opencode` | Rejects spellings from the other English locale. Setting `locale`: `en-US` or `en-GB`. |
| `format` | PostToolUse | Edit, Write, MultiEdit | `claude`, `codex`, `opencode` | Formats the edited file with the formatter installed for its type. |
| `pr-prose` | PreToolUse | Bash | `claude`, `codex`, `opencode` | Blocks a PR or MR body that does not read as plain English. |
| `pr-confirm` | PreToolUse | Bash | `claude` | Asks before a PR or MR is created. Codex reports an `ask` decision as a hook failure and runs the command anyway, so this hook is Claude only. |
| `spec-plan-lint` | PostToolUse | Edit, Write, MultiEdit | `claude`, `codex`, `opencode` | Validates a spec `plan.md` after it is written. |
| `daily-prune` | SessionStart | none | `claude`, `codex` | Once a day, removes scratch and state past TTL, stat ledger rows older than 30 days, and merged clean worktrees. |

| `strip-ai-coauthors` | git `commit-msg` | none | git | Removes AI `Co-Authored-By` trailers (Claude, Codex, Grok, Copilot, Gemini, and similar) from commit messages. Setting `enabled`: `on` or `off`, default `off`. |

opencode has no session start event, so `daily-prune` is skipped there. `enable`
prints `<runtime>: skipped <id> (not supported)` for a hook a runtime cannot run.

## App prompt hooks

`pw-remote-approve-claude`, `pw-remote-approve-codex` and
`pw-remote-approve-qwen` ask a person before `dg pw --ext remote-approve <site> <code>` runs. They are off by default. Each
`enable` calls the adapter of one agent app and does not use `--runtime`, so
`disable --all --runtime claude` or `codex` removes only that adapter and
`disable --all` removes all of them, each from the config folder that its environment
variable selects. The command needs `dg` on the PATH.

This version of dg has no `remote-approve` command yet. Until a version adds it, these hooks only
prepare the prompt: `dg pw --ext remote-approve` answers that the verb is unknown, also after a Yes.

| Id | Writes | Shell tool |
| --- | --- | --- |
| `pw-remote-approve-claude` | The ask rule `Bash(dg pw --ext remote-approve:*)` in `permissions.ask` of `~/.claude/settings.json`, then the hook entry | `Bash` |
| `pw-remote-approve-codex` | `$CODEX_HOME/rules/dg-pw-remote-approve.rules` (a `prompt` rule), then the hook entry in `hooks.json` | `Bash` |
| `pw-remote-approve-qwen` | A `PreToolUse` group in `~/.qwen/settings.json` with `onFailure` of `block` | `run_shell_command` |

Each adapter writes the rule first and the hook second. If the second write
fails, the command still gets a prompt. An adapter changes only what dg owns:
the exact ask string, the owned hook commands and the two dg-named files. If the Codex rules file has
other content than dg writes, `enable` and `disable` stop before they write anything.

The hook does not parse shell. It strips quotes, backslashes and line joins from the command text. If the text then holds the word `remote-approve`, the whole command must be the one plain form: `dg pw --ext remote-approve <site> <code>` with single spaces, no quote, a site like `https://example.org` (a valid host, and a port up to 65535 if there is one) and a code like `ABCD-EFGH`. Only spaces, tabs and newlines can stand before or after it. Anything else that holds the word exits with 2. That includes a chain, a pipe, a redirection, a wrapper, a shell layer such as `bash -lc '...'`, a variable and a substitution. It also includes a harmless command that only mentions the word, such as `grep remote-approve docs`. The word is the whole verb: the hook ids such as `pw-remote-approve-claude` do not match. A bracketed IPv6 site is not accepted, because the shell reads the brackets as a pattern; use the link from remote-ask for it. A command that does not hold the word is not the hook's business. A plain command writes a marker file
`pw-remote-approve.<sha256 of site, newline, code>` in the hooks scratch folder, mode `0600`, with
the app, site and code.

Limits:

- A Claude Code or Codex rule matches a command prefix, so the hook is what blocks a longer command.
- An agent can still hide the word by building it at run time from parts. The hook does not stop that. The daemon still asks for the code.
- A Codex hook cannot ask. The Codex rule asks, and an AI reviewer can answer it. `enable` and the approval
  check refuse Codex when `approvals_reviewer` is set to anything but `user`. Otherwise Codex gets a warning,
  because a flag, a profile or the desktop app can change the reviewer.
- Codex runs a new hook only after you trust it with `/hooks`. dg cannot see that. Until then the rule still asks,
  but no marker is written and the approval check refuses.
- `disable` removes the exact ask rule `Bash(dg pw --ext remote-approve:*)` from Claude Code settings, even if you added the same rule yourself.
- A hook that fails does not block on Claude Code. The ask rule is what asks there.
- Grok Build is not supported: its hooks fail open (a failed hook runs the command with no question). Use the passkey page when it is available.

## When an app prompt is active

An adapter reports ready only when each setting in the files that dg reads has a form that dg knows to be harmless. The harmless forms are in `pkg/skills-cli/src/hooks/settings/known-forms.ts`. All other cases are not ready:

- `missing`: a switch that turns off hooks or prompts has any value but its harmless one (also `"true"`, `1` or `null`), a rule list is not a list of strings, or a file that exists cannot be read or parsed or is not a regular file, a symlink in its path leads to nothing, or a file stands where a settings folder belongs. For Claude Code this includes a `.git` file that names a git folder that dg cannot read. A file that does not exist is fine, because hooks and prompts are on by default.
- `unverified`: dg found a setting that it does not know, or that can stop the prompt in a way that dg cannot see. `enable` and the approval check name these settings in a warning. This is common and does not mean that the prompt is broken. It happens for `env` values, enabled plugins, a sandbox, an unknown key, an unknown hook event, hook type or hook field, a `ConfigChange` or `PreSkillShellCommand` hook, and a hook that is not built into dg (also a dg plugin hook) that runs on the shell tool before the command or answers a permission request.

A deny rule gives `missing` when the rules of all layers together are sure to cover every approval command. A rule that can cover some approvals, and a rule that dg cannot read, such as `Bash(timeout:5)` or a Qwen Code rule with a `$NAME` variable, give `unverified`. When dg checks one approval, only the rules that cover that command, or that dg cannot read, count. A folder or settings path variable with a relative path gives `missing`, and `enable` and `disable` stop before they write when it moves a config folder. `enable` exits 1 with "written but not active" when the state is `missing`. Layers that dg reads: the user folder, the project folders from the working directory up to the git root (with a symlink, also from the real folder), and the system or managed files.

| App | Moves the folder | Layers read | Turns hooks off | Turns prompts off | Not read (named) |
| --- | --- | --- | --- | --- | --- |
| Claude Code | `CLAUDE_CONFIG_DIR` | `~/.claude/settings.json`, `.claude/settings.json` and `.claude/settings.local.json` from the working directory (and `CLAUDE_PROJECT_DIR`) up to the git root, the local file of the main checkout for a linked worktree, `/etc/claude-code/managed-settings.json` and `managed-settings.d/*.json` (macOS: `/Library/Application Support/ClaudeCode`) | `disableAllHooks`, `allowManagedHooksOnly`, `strictPluginOnlyCustomization`, `CLAUDE_CODE_SAFE_MODE`, `CLAUDE_CODE_SIMPLE`; an async, disabled or non-command entry, one with a `timeout` below 5 or above 999 seconds, a second dg entry that is broken, or one with a field that dg does not know, such as `if` (`enable` repairs it); a launcher that is gone, not executable, on a relative path, not in an absolute `PATH` folder, or behind a relative or empty `PATH` folder | `allowManagedPermissionRulesOnly` (the ask rule is a user rule), `permissions.denyInsteadOfPrompting`, `permissions.defaultMode` of `dontAsk` or a mode that dg does not know, a `permissions.deny` rule that covers the command (`bypassPermissions` still honors an ask rule) | `--settings` and other command-line flags, environment variables that are not in this table, a project folder above the git root, server-managed settings, MDM and registry policy. On Windows no managed file is read, so the state is `unverified` and never `ready`. |
| Codex | `CODEX_HOME` | `config.toml`, `<profile>.config.toml`, `[profiles.*]`, `.codex/config.toml` from the working directory up to the git root, `/etc/codex/config.toml`, `/etc/codex/managed_config.toml`, `/etc/codex/requirements.toml` (Windows: `%ProgramData%\OpenAI\Codex\requirements.toml`) | `features.hooks = false`, `features.codex_hooks = false`, `allow_managed_hooks_only = true`, also pinned in `requirements.toml` | `approval_policy` other than `on-request` (`never`, granular); `allowed_approval_policies` without `on-request`; `allowed_approvals_reviewers` without `user` is refused | `-c` and `--profile` flags, `--yolo`, a `forbidden` rule in another rules file, the trust or enabled state of the hook, hooks of someone else, cloud-managed requirements, macOS MDM requirements, the desktop app. This is why Codex is never ready. |
| Qwen Code | `QWEN_HOME` | `~/.qwen/settings.json`, `.qwen/settings.json` from the working directory (and `QWEN_PROJECT_DIR`) up to the git root, the system settings and system defaults files (`QWEN_CODE_SYSTEM_SETTINGS_PATH`, `QWEN_CODE_SYSTEM_DEFAULTS_PATH`) | `disableAllHooks`, `hooks.disabled` with any `PreToolUse` key or a key of an unknown version, `enabled: false` on the entry, `QWEN_CODE_SAFE_MODE`, `QWEN_CODE_SIMPLE` | `permissions.deny`, `tools.exclude` or `tools.disabled` that covers the command; a `tools.core` list with no shell tool (`unverified` when it holds a `$NAME` variable). No mode does: a hook `ask` prompts also in YOLO; headless runs deny | command-line flags, `.env` files, hooks of extensions, a project folder above the git root. On Windows no system file is read, so the state is `unverified` and never `ready`. |

What the marker proves: the hook saw this exact command. It does not prove that the person approved it.
The hook runs before the app asks, so a No at the prompt leaves a marker that stays valid for 10
minutes (`APP_PROMPT_MARKER_MAX_AGE_MS`). The same command in a form that no hook sees passes the check in
that time. The hook removes markers older than that when it writes a new one. So this method does not stop an agent that works against the person. It is off by default.

## Strip AI co-authors

`dg hooks enable strip-ai-coauthors` runs in a git repo. It writes
`.git/hooks/commit-msg`, moves an existing hook to `commit-msg.dg-orig` and runs
it after the strip, and turns `hooks.strip-ai-coauthors.enabled` on in `config.toml`.
It stops when `core.hooksPath` is set. `disable strip-ai-coauthors` restores the
old hook and turns the setting off. The setting is global, so `hooks set
strip-ai-coauthors enabled off` pauses every repo. `DG_STRIP_AI_COAUTHORS=1` or
`0` overrides it. A trailer goes only when its email is a known AI or bot address, or its name is an AI name and its email is a noreply address or missing. `Claude Martin <claude.martin@gmail.com>` stays. `dg meaningful apply-json` reads the same switch.

## Where the entries go

| Runtime | File | Shape |
| --- | --- | --- |
| Claude | `~/.claude/settings.json` | `hooks.<event>[]` groups with a `matcher` and a `command` entry |
| Codex | `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`) | Same shape as Claude. Edit hooks match `apply_patch\|Edit\|Write`. |
| opencode | `~/.config/opencode/plugins/dg-hooks.js` | A generated plugin file. `XDG_CONFIG_HOME` replaces `~/.config`. |

opencode loads `dg-hooks.js` from its `plugins` folder. It never loads a bare
package name, so `enable` and `disable` remove a stale `dg-hooks` entry from the
`plugin` list in `opencode.json`.

Each entry runs `<bin>/dg hooks run <id>`, where `<bin>` is the launcher folder
(see [Where dg keeps its files](install.md#where-dg-keeps-its-files)). Hook
settings, such as `locale`, live in the `[hooks]` table of `config.toml` in the
dg config folder, not in the tool settings. `dg hooks set` and
`dg config set hooks.<id>.<key>` both write there. Older releases kept them in
`config.json`; the first `dg` command after the upgrade moves them. See
[configuration](config.md).

## The owned marker

dg owns an entry only when its whole command is a path ending in `dg`,
then `hooks run`, then one hook id. The match is anchored at both ends. Your own
hooks never match, even when they mention `dg`.

- `enable` adds or refreshes owned entries. It leaves every other key and entry alone.
- `disable` removes owned entries only.
- For opencode, the first line of `dg-hooks.js` is the marker
  `// generated by dg hooks; do not edit`. A `dg-hooks.js` without it is
  yours. The command stops and asks you to move it aside.

## Concurrency

Other tools write the same settings files. `enable` and `disable` read the file,
change it in memory, and read it again before the write. If the file changed in
between, the command starts over, up to three times, then stops with
`kept changing; try again`. The write is an atomic rename. The command keeps the
file mode, follows a symlink to its target, and creates new files with mode
`0600`.

A file that is not valid JSON stops the command before any runtime changes.
Fix the file and run the command again.

## Uninstall

```sh
dg hooks disable --all
```

This removes every owned entry from every runtime and deletes `dg-hooks.js` when
no hook is left. Then run `dg doctor hooks` to confirm no stale entry
remains.

## Latency

Each hook starts a `dg` process, so a hook adds delay to every tool call
it matches. The 40 ms latency budget arrives with a later change. Until then,
hooks are slower than plain shell hooks. Keep your own shell hooks if the delay
matters to you.

## Doctor

`dg doctor hooks` checks that the skill files exist, that the settings of each
runtime and of Qwen Code parse (for Claude Code also the file in the folder that
`CLAUDE_CONFIG_DIR` selects), that no owned entry points at a missing `dg`,
and that allow rules cover `dg hooks status`, `list` and `disable`.
It warns when a broader rule also allows `hooks enable`, because Claude then
stops asking before it enables a hook.
