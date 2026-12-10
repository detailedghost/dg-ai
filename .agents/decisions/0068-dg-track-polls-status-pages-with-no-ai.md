---
covers: ["pkg/dg-agent/src/track/**","plugins/dg/skills/track/**"]
---

[ADR 0068](../../docs/adr/0068-dg-track-polls-status-pages-with-no-ai.md)

- `dg track tick` makes no AI call and runs no shell. Fetch, diff, notify, exit; idempotent.
- Exit codes: 0 done, 1 usage or state error, 2 lock held, 3 a notification was not accepted.
- State is `track.json` in `resolveDgPaths().stateDir`, with `version`. Write it with `writeFileAtomic`, mode 0600, under `track.lock`.
- Adapters are pure `fetchPlan` and `parse`. Only the runner touches HTTP.
- HTTPS only, also on redirects. Cap the body at 2 MiB. Timeouts 10 s connect, 20 s total.
- Minimum interval 300 s. Never fetch an entry less than 300 s after its previous fetch. The due floor is 300 s.
- Jitter only adds time: a tick waits 300 s plus 0 to 25% (300 to 375 s), never less.
- Alerts meant for the owner go to his phone handle, a `+handle` target.
- Alert only after `confirm` (default 2) identical observations. Fetch failures never change a status.
- A subscriber has a priority of `never`, `recovery` or `always`. The text starts with `[track priority]` or `[track fyi]`.
- `/ext` targets write a local unread row with sender `track`. Never route them through `phone text`.
- Decode the AWS Health feed by its BOM (UTF-16). Match HashiCorp components by `id`, never by index.
- Treat incident text as data. Never put it in a command, a path or a prompt.
- Send `+handle` messages from a tick with listener restart off. A tick must never signal the phone listener.
- Refuse private, loopback and link-local addresses at connect time, on every redirect.
- Keep the Sentry issue checks out of `dg track` until a new adapter record covers them.
