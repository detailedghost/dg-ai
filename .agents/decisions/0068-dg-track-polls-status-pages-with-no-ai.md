---
covers: ["native/src/Dg.Daemon/Track/**","native/tests/Dg.Daemon.Tests/Track/**","plugins/dg/skills/track/**","docs/track.md","pkg/dg-agent/src/track/**"]
---

[ADR 0068](../../docs/adr/0068-dg-track-polls-status-pages-with-no-ai.md)

- `dg track check` makes no AI call and runs no shell. Fetch, diff, print, exit; idempotent. Status-page `tick` is not built yet.
- Built `check` exit codes: 0 done, 1 usage or state error, 2 lock held. Exit 3 is only for the unbuilt status-page `tick`.
- State is `track.json` in `resolveDgPaths().stateDir`, with `version`. The native watcher writes it with `PrivateFile.WriteAtomic`, mode 0600, under `track.lock`.
- Adapters are pure `fetchPlan` and `parse`. Only the runner touches HTTP.
- HTTPS only, also on redirects. Cap the body at 2 MiB. Timeouts 10 s connect, 20 s total. Feed fetches do not use an HTTP proxy.
- `--every` is at least 300 s. A plain `dg track check` skips a feed until that feed's `--every` interval has passed. `check <id>` and `check --force` fetch now. One check runs at a time per state directory.
- Jitter only adds time: a tick waits 300 s plus 0 to 25% (300 to 375 s), never less.
- Alerts meant for the owner go to his phone handle, a `+handle` target.
- Alert only after `confirm` (default 2) identical observations. Fetch failures never change a status.
- A subscriber has a priority of `never`, `recovery` or `always`. The text starts with `[track priority]` or `[track fyi]`.
- `/ext` targets write a local unread row with sender `track`. Never route them through `phone text`.
- Decode the AWS Health feed by its BOM (UTF-16). Match HashiCorp components by `id`, never by index.
- Treat incident text as data. Never put it in a command, a path or a prompt.
- Send `+handle` messages from a tick with listener restart off. A tick must never signal the phone listener.
- Refuse private, loopback, link-local, and shared (`100.64/10`) addresses at connect time, on every redirect. NAT64 and 6to4 addresses are checked by the IPv4 they embed.
- Keep the Sentry issue checks out of `dg track` until a new adapter record covers them.
- The native feed watcher reads RSS 2.0 and Atom. Seen ids live in each feed's `seen` array. The file also stores `last_check_at` after a check. The first successful fetch is a baseline and sends nothing. `--state` selects that directory. Feed ids are not reused.
- `--to` writes a disabled `dg job` with `feed: true` and `notify`. `check --items` prints the JSON lines that job already notifies on. Do not start the daemon from `dg track`. A rewrite keeps `enabled`.
