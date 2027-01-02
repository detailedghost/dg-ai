# Configuration

dg keeps its settings in one file, `config.toml`, in the dg config folder.
`dg config` reads and changes it. Secrets never go in this file. They
stay in the encrypted credential store, and the file holds only a reference to
them.

## Where the file is

| Platform | Path |
| --- | --- |
| Linux | `~/.config/dg/config.toml`, or `$XDG_CONFIG_HOME/dg/config.toml` when `XDG_CONFIG_HOME` is an absolute path |
| macOS | `~/Library/Application Support/dg/config.toml` |
| Windows | `%APPDATA%\dg\config.toml` |
| Any, with `DG_HOME` set | `$DG_HOME/config/config.toml` |

`dg config path` prints the path for this machine. The path comes from
`resolveDgPaths().configTomlPath`, the same source as every other dg path
(ADR 0025).

Set `DG_HOME` to a temporary folder to keep a test or a trial run away from your
real settings. With `DG_HOME` set, dg never reads `~/.config/dg`. Set
`DG_PATH_FENCE` as well to make dg stop with an error when any dg path, the
config folder included, falls outside the fence. The test runner sets both.

## Sections

Every key below is optional. A missing file, or a missing key, gives the
default.

| Key | Type | Default | What it does |
| --- | --- | --- | --- |
| `pw.mode` | string | `auto` | Which browser `dg pw` drives: `ext`, `local` or `auto`. `ext` drives your real browser through the paired extension. `local` drives a Playwright browser that dg starts. `auto` uses the extension when it is paired and connected and the call fits it, else a local browser. `--ext`, `--local` and `DG_PW_MODE` (`ext` or `local`) win over this key. This key replaced `browser.mode`, which is now an error. `DG_BROWSER` is the browser executable path, not a mode. Verbs such as `route`, `state-save` and `video-start` run local in every mode. See [pw browser mode](pw.md#browser-mode-auto-ext-and-local). |
| `pw.phi_sites` | list of strings | empty | Site keys that hold patient data, such as `["https://ehr.example.org"]`. A site key is a scheme, a registrable domain and any non-default port. In `--ext` mode, `dg pw` refuses on a listed site and its subdomains every verb that returns page data, and a target that searches by text or value. In local mode, the Playwright browsers that dg starts (also those of `dg demo`, `dg verify` and `ssms`) do not load a listed host and its subdomains at all. The list holds at most 256 entries, and the browser rules for its hosts take at most 130,944 bytes, because Linux limits the size of one program argument. That is about 120 hosts of the longest length. A larger list is a config error, so no browser starts until the list is shorter. dg refuses a change to this list that removes a site or narrows one, so the person edits `config.toml` for that; this guards against an agent that uses dg, not against a program with your file rights. The full verb list for each mode is in [pw](pw.md#real-browser---ext). |
| `pw.blood` | boolean | `true` | Runs Blood Browser first for a headless `--scratch` `dg pw open` when it is installed. A session with a profile or a saved login never uses it, and it never runs while `pw.phi_sites` holds a site or cannot be read. `DG_PW_BLOOD` beats this key: `1`, `true`, `yes` or `on` turn it on, and `0`, `false`, `no` or `off` turn it off. Set it to `false` to get Chromium for each open, or pass `--browser=chromium` for one open. dg does not download Blood Browser; the person installs it. |
| `tray.style` | string | `dg` | `dg` or `system`. The menu style of the taskbar ghost. This release reads the key; dg config set does not write it, and nothing uses it yet. A dg older than this release stops on a config file that has a [tray] section. |
| `tray.motion` | string | `full` | `full` or `still`. Keeps the taskbar ghost still. This release reads the key; dg config set does not write it, and nothing uses it yet. A dg older than this release stops on a config file that has a [tray] section. |
| `front.enabled` | boolean | `true` | Runs the native front door as `dg`. Set `false` to run the Bun dg for every command. `DG_FRONT=0` does the same for one shell. With the front door off, `dg config list` and `dg config doctor` print an error and exit 1, because only the front door runs them. To get them back, unset `DG_FRONT`, set `front.enabled = true`, or run `dg install` if the native binary is missing. |
| `phone.native` | boolean | `true` | Runs the phone listener (`dg agent phone listen`) in the native front door. Set `false` to run it in the Bun dg. `DG_PHONE_NATIVE=0` does the same for one shell, and `DG_PHONE_NATIVE=1` forces the native listener. The native listener also steps aside, with no setting, when `phone.db` is missing or not at schema 10 (a legacy phone-friend migration that is still pending leaves it missing), the SQLite library is missing, the number key is not in the credential store, or another listener runs. `DG_FRONT=0` and `front.enabled = false` already send every command to the Bun dg. |
| `daemon.native` | boolean | `true` | Runs the daemon (`dg daemon serve`, the other `dg daemon` verbs, `dg job` and `dg autostart`) in the native front door. Set `false` to run the Bun daemon. `DG_DAEMON_NATIVE=0` does the same for one shell, and `DG_DAEMON_NATIVE=1` forces the native daemon. Another value of `DG_DAEMON_NATIVE` uses this key. A config.toml that does not parse runs the Bun daemon, which reports the error. `DG_FRONT=0` and `front.enabled = false` already send every command to the Bun dg. A breaker runs the Bun daemon after 3 native starts in 10 minutes that stop before the pid file is written. It stays open until the dg version changes or `DG_DAEMON_NATIVE=1` starts the native daemon. A one-shot `dg daemon __prestart` run that fails is not a failed start. |
| `db.migrate` | boolean | `true` | Moves the credentials from `credentials.db` into the `cred_` tables of `dg.db`. `DG_DB_MIGRATE` beats this key: `1`, `true`, `yes` or `on` turn it on, and `0`, `false`, `no` or `off` turn it off. The move runs in the one-shot `dg daemon __prestart`, which the native daemon runs at start when `dg.db` is not live yet or when the old `credentials.db` of a live home has no fence. It needs the age identity. It skips with one line when the identity is missing, and the credentials stay in `credentials.db`. Set it to `false`, or set `DG_DB_MIGRATE=0`, to turn the move off. After the move `credentials.db` is fenced, and each daemon start needs the identity. A host with `daemon.native = false` never runs the one-shot at start. See the [dg.db runbook](runbooks/dg-db.md). |
| `hooks.<id>.<setting>` | string | the hook's default | A hook setting, for example `hooks.spelling.locale = "en-GB"`. See [hooks](hooks.md). |
| `install.cli_only` | boolean | `false` | `true` on an install made with `--cli-only`, which has no extension. |
| `refs.default_repo` | string | none | The repo that a bare PR number means in `dg pw batch-open`. |
| `refs.aliases.<name>` | string | none | A short name for a repo, so `app#12` opens `acme/app` PR 12. |
| `inbox.<group>.<setting>` | any | the inbox default | Inbox settings, with the same names as the old `organizer.config.json`, for example `inbox.classifier.mode`. See [inbox cleanup](inbox-cleanup.md). |
| `ssms.allow_send` | boolean | `false` | Lets ssms send a text after the approval gate. See [ssms](ssms.md). |
| `ssms.google.send_enabled` | boolean | `false` | Turns on Google Messages sends. |
| `plugins.<name>.enabled` | boolean | `true` | Turns a plugin on or off. |
| `plugins.<name>.source` | string | none | Where the plugin comes from. |
| `plugins.<name>.fail_closed` | boolean | `false` | Makes a crash or a timeout of an external hook plugin block the tool call. The block message names the plugin and this key. `false` lets the tool call go on, as before. A plugin that is not approved, or an approval key that dg cannot read because the daemon is down, never blocks: the run prints the reason and exits 1, whatever this key says. |
| `plugins.<name>.allow_remote` | boolean | `false` | Lets a plugin whose manifest says `remote = true` connect to a remote URL. Both must be set. |
| `plugins.<name>.settings` | table | empty | The plugin's own settings. The standup skill reads `plugins.standup.settings.outlook_host`, the host of your Outlook calendar, such as `outlook.example.com`. |
| `plugins.notify.settings.enabled` | boolean | `true` | `false` turns off every `dg notify` notice: it shows nothing, prints `off` and exits 0. It also turns off the notices of `/dg:chat` and of a daemon crash. `dg snipe` alerts still show. |
| `plugins.snipe.settings.alert_to` | string | none | Your own phone target, such as `+<handle>`. `dg snipe` sends each alert there and as a desktop notice. With no value, a timed run needs the desktop notice. |
| `plugins.clockout.settings.api_key` | credential | none | Your Clockify API key, as a credential reference. Required by every `dg clockout` subcommand except `week`. |
| `plugins.clockout.settings.workspace_id` | string | your active workspace | The Clockify workspace to use. Empty means the active workspace from `GET /user`. |
| `plugins.clockout.settings.region` | string | empty | A Clockify regional subdomain, such as `<region>`, for `https://<region>.clockify.me`. Only lowercase letters, digits and hyphens are allowed. Empty means `https://api.clockify.me`. |
| `plugins.clockout.settings.time_zone` | string | the system zone | An IANA time zone that sets the week, the 09:00 start and the entry dates. `dg clockout --time-zone <IANA>` overrides it. |
| `plugins.clockout.settings.default_project` | string | none | A project name that `dg clockout inspect` always lists, with its active tasks. |
| `plugins.clockout.settings.outlook_host` | string | `plugins.standup.settings.outlook_host` | The host of your Outlook calendar. The clockout skill reads it; the CLI does not. |
| `meta.migrated` | table | empty | Written by dg: each old config file that moved into this file, with its sha256. Do not edit it. |

An example:

```toml
[hooks.spelling]
locale = "en-GB"

[refs]
default_repo = "acme/app"

[refs.aliases]
app = "acme/app"

[inbox.classifier]
mode = "rules-only"

[plugins.example]
enabled = true
source = "github:acme/example"

[plugins.example.settings]
depth = 3
token = { credential = "example-token" }
```

An unknown section or key, or a value of the wrong type, stops the command with
the file, the line, the key, and the next step:

```text
dg config: /home/me/.config/dg/config.toml:5: install.cli_only must be a boolean, got "yes". Next: run dg config edit, or dg config set install.cli_only <value>.
```

## Precedence

A setting comes from the first of these that sets it:

1. A command-line flag, such as `dg inbox --config <file>`.
2. An environment variable, such as `CLASSIFIER_MODE` for `inbox.classifier.mode`.
3. `config.toml`.
4. The built-in default.

## Secret references

A secret field holds only a reference to an entry in the credential store:

```toml
token = { credential = "example-token" }
```

Store the value first, then point the field at it:

```sh
dg credentials set example-token
dg config set plugins.example.settings.token --credential example-token
```

To set up `dg clockout`, store your Clockify API key and point the setting at it:

```sh
dg credentials set <credential-name>
dg config set plugins.clockout.settings.api_key --credential <credential-name>
```

These fields are secret fields:

- `inbox.gmail.clientSecret` and `inbox.outlook.clientSecret`.
- Any key under `plugins.<name>.settings` whose name ends in `secret`, `token`,
  `password`, `api_key` or `private_key` and holds a string, a table or a list.
  A number, such as `max_tokens = 1000`, is not a secret.
- Any string under `plugins.<name>.settings` that looks like a token: one that
  starts with `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`, `sk-`,
  `xoxa-`, `xoxb-`, `xoxp-`, `xoxr-`, `glpat-`, `AKIA`, `ASIA`, `AIza` or
  `ya29.`, or one of 32 or more letters, digits, `_` and `-` that has a
  lowercase letter, an uppercase letter and a digit.

A plain value in a secret field fails validation, and the error never prints the
value. A `{{resolve:...}}` placeholder is refused in every field. The file never
holds a secret, so you can read it, copy it and share it.

## The dg config command

| Command | What it does |
| --- | --- |
| `dg config path` | Prints the path of `config.toml`. |
| `dg config get <key>` | Prints the value, or the default when the key is unset. An unknown key exits 1. |
| `dg config set <key> <value>` | Changes one key, after it validates the result. |
| `dg config set <key> --credential <name>` | Points a secret field at a credential store entry. |
| `dg config edit` | Opens the file in `$VISUAL` or `$EDITOR`. dg saves the edit only when it validates, and keeps the old file when it does not. |

`config set` rewrites the file and drops its comments. `config edit` keeps your
text as you wrote it. `config set` does not change `ssms.allow_send` or
`ssms.google.send_enabled`; use `config edit` for those.

## Migration from older files

Before this release, dg kept its settings in several files. The first
`dg` command after the upgrade moves them into `config.toml` once:

| Old file | Where its values went | Backup |
| --- | --- | --- |
| `<config>/config.json` | `hooks` goes to `[hooks]`. Other keys stay only in the backup. | `<config>/config.json.pre-toml` |
| `<config>/cli-only` | `install.cli_only = true` | `<config>/cli-only.pre-toml` |
| `~/.config/browser-batch/config.json` | `defaultRepo` goes to `refs.default_repo`; `aliases` goes to `[refs.aliases]` | `~/.config/browser-batch/config.json.pre-toml` |
| `<state>/inbox/config/organizer.config.json` | `[inbox]`, with the same names. `clientSecret` values move to the credential store as `dg-config/inbox-gmail-client-secret` and `dg-config/inbox-outlook-client-secret`; an empty one is dropped. | `<state>/inbox/config/organizer.config.json.pre-toml` |
| `<config>/ssms/config.yaml` | `[ssms]`, with the same names | `<config>/ssms/config.yaml.pre-toml` |

`<config>` is the dg config folder above. `<state>` is the dg state folder:
`~/.local/state/dg` on Linux, `~/Library/Application Support/dg/state` on macOS,
`%LOCALAPPDATA%\dg\state` on Windows, or `$DG_HOME/state`. The inbox file moves
from `$EMAIL_ORGANIZER_HOME` instead when that is set.

How the move works:

- It runs under the install lock and checks every source first. A broken file
  stops it, names the file, and changes nothing.
- It copies each source to `<file>.pre-toml` with mode 0600 and compares the
  copy before it writes `config.toml`. An existing `.pre-toml` that differs
  stops the move, so an older backup is never overwritten.
- A secret value moves into the credential store first. When the daemon is not
  running, or the store refuses the write, the move stops and writes nothing.
  Start the daemon with `dg daemon start`, then run `dg doctor` to run the
  move again.
- It records each source and its sha256 under `[meta.migrated]`.
- The old inbox file and its backup still hold the client secret in plain
  text. Delete both once you checked that `dg inbox` works.
- It leaves every old file in place, so a rollback to an older dg reads its old
  files unchanged. dg no longer reads them once `config.toml` exists.
  `dg doctor config` warns when one of them changes after the move, and
  names `dg config edit` as the fix.
- A second run changes nothing.

Until the move runs, dg reads the old files, with secret values left out. If you
delete `config.toml`, the next `dg` command moves the old files again.

## What stays out

These keep their own files, outside `config.toml`:

- The daemon jobs table, `<state>/daemon/config.json`, and the job sources,
  `<data>/jobs/sources.json`. The daemon owns and locks them (ADR 0049).
- The exec allowlist, `<config>/exec-allowlist`. It stays a separate 0600 file
  that only you edit.
- Inbox route profiles, mappings and security files in the inbox config folder.

ssms reads `[ssms]` only from the `config.toml` in the dg config folder under the
account's passwd home. `HOME`, `DG_HOME` and `XDG_CONFIG_HOME` do not choose
that file, the same rule that held for `ssms/config.yaml` (ADR 0024).

## Memory and the JIT

On Linux and macOS, every dg command except `dg --version` and `dg hooks run` starts itself once more with the JavaScript
JIT turned off (ADR 0057). That keeps each dg process 2 to 20 MB smaller and adds
about 5 ms to each start. Commands with heavy CPU work, such as `dg adr lint --all`
on a large repo, run slower without the JIT.

- `DG_JIT=1 dg <command>` keeps the JIT for one heavy run.
- A `BUN_JSC_useJIT` value you set yourself is kept as it is.
- `dg jot`, `dg snipe`, `dg install` and `dg update` keep the JIT, because they use
  native calls that need it.
- Programs that dg starts, such as browsers, git and Bun scripts, keep their own JIT.
- On Linux, the `long-running-jit` line of `dg doctor` shows whether the daemon and
  the phone listener run without the JIT, and their memory.

## Environment files

The compiled dg ignores a `.env` and a `bunfig.toml` in the working folder.
Set environment variables in your shell or in `config.toml` instead.
