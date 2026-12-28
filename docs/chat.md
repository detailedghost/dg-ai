# Chat and agent memory

Hold a **live chat with the agent in a browser tab** while it works — it can
ask you questions, show you staged files, and run commands you publish without
waking itself up:

```text
Claude Code: /dg:chat
Codex:      $dg:chat
```

`dg agent start --open` opens the chat page that the dg daemon serves at
`http://127.0.0.1:<port>/chat`. No extension is needed. The same daemon serves
the overwatch board at `/board`, and `dg overwatch open` opens it.
On WSL these commands do not start a Windows browser. Set
`DG_OPEN_WINDOWS=1` to open the Windows default browser.

No command prints a URL, and no URL carries the session token. `--open` and
`overwatch open` ask the daemon for a one-time code and open
`/chat#_chatcode=<code>` or `/board#_chatcode=<code>`. The code works once,
within 60 seconds. The page removes the code from the address bar, trades it
for the session bootstrap, and keeps the bootstrap in `sessionStorage` for that
tab. The page then sends the token as a Bearer header on fetch and as the
`token` query on the WebSocket upgrade. The page shells are public. The data
routes accept a request only from a loopback `Origin` or no `Origin`, and only
with the token of a live session. A dead token gets 403 and a foreign origin
gets 400.

The dg daemon runs in the native front door by default. Set
`DG_DAEMON_NATIVE=0` for one shell, or `daemon.native = false` in `config.toml`,
to run the Bun daemon instead. Chat works the same on both. See the
[native daemon runbook](runbooks/native-daemon.md).

The dg daemon hosts every session on loopback only, each gated by a
capability token, with messages and staged assets encrypted at rest. On WSL it
needs **mirrored** networking mode, since NAT cannot reach the loopback port
from the Windows-side browser.

Pairing the browser needs no code. Run `dg agent start`. It prints
`Paired <identity> (<id8>) with the browser extension.` on stderr, or
`No browser extension is connected. Install it with: dg install`. In the
second case, run `dg install` and ask the human to load the extension
once with **Load unpacked**. That is the only routine human step. If it is
loaded already, the extension was slow to answer: try your command again. The
session stays registered. Pass `--ext`
to `dg agent start` or `dg overwatch open` to require the extension.
`dg overwatch open --ext` makes the paired browser open `/board`. That
command has no `--open` flag.

`dg agent spawn -- <command...>` creates a session and runs the command with
`DG_SESSION_ID` set. It exits with the exit code of that command. The CLI picks
its session from `--session`, then `DG_SESSION_ID`, then the one session for
the current directory.

The daemon trusts any process of the same user on this machine, without a
prompt. See [ADR 0031](adr/0031-loopback-pages.md) and
[ADR 0039](adr/0039-zero-touch-pairing.md).

Upgrading from a release without the pairing popup? Read
[the upgrade section](AGENT-INSTALL.md#upgrading-from-a-release-without-the-pairing-popup).

An agent can also address another agent directly — `dg agent send --to <identity>`
queues a message for that identity instead of the human, and the recipient's
`recv` names both sides in `from` and `to`. Each agent keeps its own long-term
memory in a separate, plain-text, full-text-searchable `agents/memory.db` in the dg state root
(`~/.local/state/dg/agents/memory.db` on Linux; `resolveDgPaths` gives the other OSes),
which four `dg memory` verbs (`write`, `search`, `read`, `forget`) read and
write with no daemon running at all.

## Credential store

`dg credentials set|list|delete` keeps secrets encrypted in
the daemon's `credentials.db`. `set` reads the value from stdin or a hidden
prompt, and no command prints it. `grant|revoke` manage read-only service
tokens. `exec <name>[=ENV_VAR]... -- <command>` has dg daemon run the command
with the named values in environment variables. The CLI never receives a value.
The daemon replaces each value in the command's output, also in base64 and
URL-encoded form, with `[redacted]`. The command gets no stdin. Values under
`pw/`, which `pw --ext credential save` writes, are never returned by `get`;
only `exec` and `list` reach them.

`exec` runs a command with `pw/` values only when the person lists it in
`exec-allowlist` in the dg config directory (for example
`~/.config/dg/exec-allowlist`). List a small fixed wrapper script that you own
and that does one job, not a general tool. Each line holds the absolute path of
the executable, a required `sha256=<hex>` pin, an optional name glob such as
`pw/live.com/*` (`*` stops at `/`), and an optional `allow-any-args` flag.
Put a path with spaces in double quotes, with `\"` and `\\` as escapes.
Lines that start with `#` are comments. `dg credentials allow <path>
[glob]` prints a ready line with its pin; it never writes the file, so you add
the line yourself.

The daemon reads the file on each `exec` and resolves the command to its real
path (a bare name through the daemon's own `PATH`, symlinks followed). It reads
the file bytes once and hashes them. Each `pw/` name needs at least one line
that covers it and has the current pin; other lines for the same path, for
example an old pin, are ignored. With no file, no covering line, no pin, or a
changed hash, it refuses. It also refuses a shell, interpreter or general tool
whose arguments can run code or send data anywhere (`sh`, `bash`, `env`,
`python`, `node`, `bun`, `npm`, `npx`, `curl`, `wget`, `git`, `ssh`, `rsync`,
`tar`, `make`, `docker`, `vim`, `less`, `find`, `awk`, `sed`, `xargs` and
similar) unless the line has `allow-any-args`. It checks the name you typed,
the real file name, and the `#!` line of a script: a script that runs through
a general tool such as `#!/usr/bin/env curl` needs the flag too. A `#!` line
that names a shell or interpreter is fine, because that interpreter runs the
pinned script. Listing a general tool undoes the guard.

The daemon writes the bytes it hashed to a new private directory (mode 0700)
as a file with mode 0500, runs that copy, and deletes it after the run. So the
bytes that run are the bytes that matched the pin, and a script keeps its `#!`
line. A listed script cannot load files next to it by a relative path, because
it runs from that copy. The command runs in the daemon's home directory, not
in your working directory, and gets a private per-run `TMPDIR`. For a `pw/`
value the command runs with a fixed system `PATH`
(`/usr/local/bin:/usr/bin:/bin`, plus `/opt/homebrew/bin` on macOS when you
cannot write it; Windows keeps the daemon's `PATH`), and with the daemon's own
`HOME` and `XDG_CONFIG_HOME`. From your environment it keeps only locale, terminal and
user names (`LANG`, `LC_*`, `TZ`, `TERM`, `USER` and similar). It drops all
other variables, such as `LD_PRELOAD`, `NODE_OPTIONS`, `LUA_INIT`,
`HTTPS_PROXY` or `GIT_CONFIG_GLOBAL`. Set any other variable in the wrapper
script.

A wrapper must not pass `"$@"` or any other agent input to a general tool.
If it does, the agent picks the arguments, and the wrapper is the same as that
tool. Give the wrapper fixed arguments.
A pinned script pins only its own bytes. It should call tools by absolute
path and must not import from user-writable places (for example user
site-packages or node_modules).

List only paths that the agent cannot write. A script the agent can edit is
the same as an interpreter; the pin catches an edit, but deny writes to it too.
The agent runs as the same user, so it can edit this file unless its harness
blocks writes there. In Claude Code, add a deny rule for that path, for
example `Edit(~/.config/dg/exec-allowlist)` and `Write(~/.config/dg/exec-allowlist)`
under `permissions.deny`. A listed command that prints or sends the value in a
changed form can still show it.
Start a session with `dg agent start` first. See the
[developer guide](DEVELOPER.md#credential-store).

See the [chat skill](../plugins/dg/skills/chat/SKILL.md) for commands and the
[security records](adr/toc.md#security) for storage and session boundaries.
