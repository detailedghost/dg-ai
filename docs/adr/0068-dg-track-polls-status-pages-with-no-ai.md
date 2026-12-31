# dg track polls status pages with no AI

Status: Proposed
Date: 2026-12-10
Topic: Platform
Level: technical

This record is Proposed. The native feed watcher is built and uses `check`, not `tick`. The status-page adapters below are not built yet. It fixes the CLI, the state file, the adapters and the delivery path.

## Context

- An agent that watches a vendor outage today runs an AI routine on a timer. Each check costs tokens, even when nothing changed.
  The only watch in use polls one component on one status page, about every 15 minutes, and deletes itself on recovery.
- The same job needs no model. Fetch a JSON document, compare it with the last one, and speak only when a status changes.
- Status pages do not share one API. The three families checked on 2026-12-10 differ in endpoints, status words and cache headers (see
  [Adapters](#adapters)).
- Subscribers are agents, not only phone contacts. Some agents sit behind a forwarder that wakes them. Some changes need a priority
  message and others an FYI. The phone `text` verb cannot reach an extension of the sender's own number (see [Delivery](#delivery)).
- `dg agent phone watch` already exists and means "poll unread messages". The new command is `track`, so the two never collide.

## Decision

Add one flat command, `dg track`, with the verbs `add`, `remove`, `list` and `tick`. A tick is one idempotent pass that fetches,
diffs, notifies and exits. It makes no AI call. Subscriptions live in one JSON file in the dg state folder. The phone listener runs a
tick every 5 minutes plus jitter of 0 to +25% (300 to 375 s), and machines without a listener run the same command from cron, a systemd timer or `dg job`.

### CLI

```text
dg track add <provider> <url-or-preset> [--component ID]... [--to TARGET[:PRIORITY]]... [--name NAME]
             [--confirm N] [--remove-on-recovery] [--json]
dg track add <preset> [--component ID]... [--to ...]... [--json]
dg track remove <id> [--to TARGET]... [--json]
dg track list [--json]
dg track tick [--dry-run] [--json]
```

| Piece | Rule |
|---|---|
| `<provider>` | `statuspage`, `statusio` or `aws-health`. |
| `<url-or-preset>` | An `https://` base URL, or a built-in preset such as `hashicorp/hcp-terraform`. A preset names its provider, so `add <preset>` alone is valid. |
| `--component ID` | Repeatable. Omit it to track every component the source lists. A preset fills in its own component IDs. |
| `--to TARGET[:PRIORITY]` | Repeatable subscriber. `TARGET` is `+handle`, `+handle/ext` or `/ext` (an extension of this machine's own number). `PRIORITY` is `never` (default), `recovery` or `always`. |
| `--confirm N` | Observations in a row needed before an alert. Default 2. |
| `--remove-on-recovery` | Delete the entry after its recovery messages are accepted for every subscriber. |
| `add` twice | Merges by `(provider, url)`: it adds components and subscribers and keeps the id. It never resets a baseline. |
| `remove <id>` | Deletes the entry. With `--to` it deletes only those subscribers. |
| `tick --dry-run` | Fetches and diffs, prints what it would send, writes no state and sends nothing. |

Output follows the rest of dg. Every verb prints one JSON document on stdout with `--json`. Without it, `list` prints a table and `tick`
prints one summary line on stderr. Errors are one line on stderr.

| Exit | Meaning |
|---|---|
| 0 | Done. This includes "nothing changed" and fetch failures that are still below the failure threshold. |
| 1 | Usage, config or state error (`DgCliError`): bad URL, non-HTTPS, unknown preset, unreadable or newer-version state file. |
| 2 | The lock was held (`tick` at once, `add` or `remove` after a 10 s wait). Nothing ran. |
| 3 | The pass finished but at least one notification was not accepted. The change stays pending and is retried on the next tick. |

`tick --json` prints `{checked, due, changed:[{id, component, from, to, incident?}], unreachable:[id], sent, failed, skipped_not_due}`.

### Feeds

The built native command watches RSS 2.0 and Atom. Status pages stay specified
in the rest of this record until those adapters ship. A feed has no component list and no confirm
counter. An entry is new, or it is not. Sentinel, or any bot, subscribes with
`--to` and hears about new entries through the daemon job feed (`feed: true`
and `notify` in [ADR 0049](0049-jobs.md)).

```text
dg track add <https-url> [--name NAME] [--to IDENTITY] [--every 5m] [--state DIR] [--json]
dg track list [--state DIR] [--json]
dg track remove <id> [--to [IDENTITY]] [--state DIR] [--json]
dg track check [<id>] [--dry-run] [--force] [--items] [--state DIR] [--json]
```

- The url is `https://` only. `add` of the same url keeps the id, the baseline and the seen set.
- `--to IDENTITY` is one daemon notify identity, the same string as
  `dg job add --notify`. `add` then writes a disabled job `track-<id>` with
  `feed: true`. `dg job enable track-<id>` arms it. A later rewrite of that
  job keeps its `enabled` value. The job runs
  `dg track check <id> --items --state <stateDir>`.
- `--items` prints one JSON object per new entry. `id` and `title` are always
  present. `url` and `meta` are omitted when the entry has none. That is the
  shape the job feed parser already accepts. The daemon stores an unseen
  fingerprint and notifies the identity. There is no AI call.
- The first successful fetch is a baseline. It records every entry and sends nothing.
- The entry id is the Atom `id`, else the RSS `guid`, else the link, else
  `sha256:` plus the lowercase hex SHA-256 of the title, the date and the
  summary. An id or link longer than 512 characters is stored as that same
  `sha256:` form. Seen ids live in `track.json`. Every id from the current
  document is kept, then previously seen ids, and the set stays at 2000
  unless the current document itself is larger.
- The built feed file is `{"version":1,"feeds":[...]}`. `last_check_at` is
  present after a check and omitted before that.
  Each feed holds `id`, `name`, `url`, `every_s`, `failures`, `baselined` and
  `seen`, plus `to`, `job` and `http` when those are set. The status-page
  `entries` and `last_tick_at` shape below is not the file this command writes.
- A response body is accepted on HTTP 200 through 299 except 204. Other statuses fail the check.
- A conditional GET sends `If-None-Match` and `If-Modified-Since`. A 304 is a
  success with no new entries.
- The connect timeout is 10 s. The total timeout is 20 s across every redirect.
  The body cap is 2 MiB. Redirects stop at 3 and must stay `https://`.
  A private, loopback, link-local or shared (`100.64/10`) address is refused,
  including a name that resolves to one. Feed fetches set `UseProxy` false,
  so a proxy cannot skip that connect-time check.
- `check` with no id skips a feed until `every` has passed. `every` is at least
  300 s. `check <id>` and `check --force` fetch now.
- `--dry-run` fetches and prints the diff and writes nothing.
- A failed fetch increments `failures`, leaves the seen set alone, and does not
  notify. `list` marks the feed unreachable at 3 failures.
- Exit codes stay 0 for a finished pass, 1 for a usage or state error, and 2
  when the lock is held. A fetch failure is exit 0.

### Scheduling

- **Listener.** The phone listener starts `dg track tick` as a child process every 5 minutes plus jitter of 0 to +25% (300 to 375 s). A child
  process keeps the C# and Bun listeners identical and keeps the listener's RAM budget ([ADR 0067](0067-the-phone-listener-runs-native.md))
  free of adapter code.
  The listener runs a tick only when the state file has at least one entry.
- **No listener.** Run `dg track tick` from cron or a systemd timer, or add `dg job add --every 5m -- dg track tick` (the daemon
  job model of [ADR 0049](0049-jobs.md)). Any of these is safe at any frequency, because each entry has a due time.
- **Due check (decided, open question 6).** Every check of a tracked status page is at least 300 s after the previous check of it. The due floor is 300 s, and
  an entry is due only when `now >= http.fetched_at + 300 s`, and a skipped entry keeps its old `fetched_at`. A caller that fires more often, or a manual `dg track tick`, fetches nothing for an
  entry that is not due. Jitter only adds time: a tick waits 300 s plus 0 to 25% (300 to 375 s), never less, so jitter never makes a pass skip a due entry.
- **Watchdog.** A box watchdog reports `track-stale` when `last_tick_at` is more than 30 minutes old and the file has entries. A
  missing or empty file is not stale.
- **Trade-off against a separate timer.** The listener already runs all day, so no new unit is installed, and a person who set up the
  phone gets tracking for free. The cost is coupling: no listener means no ticks, a listener restart resets the timer, and a tick
  failure must never touch the listener. A separate timer is independent and survives a phone outage, which matters most when the phone
  relays are the thing that is down. The decision keeps both: the same `tick`, two callers, and the stale check covers either.

### State

The file is `track.json` in `resolveDgPaths().stateDir`: `$DG_HOME/state/track.json` when `DG_HOME` is set, otherwise the per-OS
state root ([ADR 0025](0025-per-os-layout.md), for example `~/.local/state/dg/track.json` on Linux). The file holds no secret.

```json
{
  "version": 1,
  "last_tick_at": "2026-12-10T14:40:12Z",
  "entries": [
    {
      "id": "t1",
      "name": "HCP Terraform",
      "provider": "statuspage",
      "url": "https://status.hashicorp.com",
      "components": ["01K7FBWXHZSMHNQWYKSQFKHVHN"],
      "confirm": 2,
      "interval_s": 300,
      "remove_on_recovery": true,
      "subscribers": [
        {"to": "/bot-a", "priority": "recovery"},
        {"to": "/bot-b", "priority": "recovery"}
      ],
      "http": {"etag": null, "last_modified": null, "fetched_at": "2026-12-10T14:40:12Z"},
      "failures": 0,
      "outbox": [],
      "unreachable_sent": false,
      "status": {
        "01K7FBWXHZSMHNQWYKSQFKHVHN": {
          "name": "HCP Terraform",
          "confirmed": "major_outage",
          "raw": "full_outage",
          "pending": null,
          "pending_count": 0,
          "since": "2026-12-10T08:00:00Z"
        }
      }
    }
  ]
}
```

- **Normalized status.** Adapters map their words to `operational`, `degraded`, `partial_outage`, `major_outage`, `maintenance` or `unknown`.
  The source word stays in `raw`.
- **Baseline.** `add` fetches once and records the current status as `confirmed` without an alert. The first alert needs a change.
- **Observation counter.** A new status becomes `pending` with `pending_count` 1. The same status again adds 1. A different status
  restarts the count. A return to `confirmed` clears `pending`. At `pending_count >= confirm` the status becomes `confirmed` and one
  change is queued.
- **Outbox.** A confirmed change adds one `{key, to, class, text, changed_at, attempts}` row per subscriber to `outbox` in the same
  write that confirms it. A tick sends the outbox rows, removes each accepted row and keeps each refused row for the next tick. The key
  is `<component>:<changed_at>:<to>`, so a crash between send and write sends at most one duplicate.
- **Dead rows.** `add` checks that each `+handle` is a contact and each extension matches the name rule, and refuses the rest with exit 1. A
  row that is still refused after 24 hours or 20 attempts is marked `dead`, is not retried, and is counted in `list`. A dead row is deleted
  after 7 days.
- **Failure counter.** `failures` counts fetches in a row that timed out, returned a non-2xx, broke the size cap or failed to parse. A
  success resets it.
- **Atomic writes.** A tick writes a temp file in the same folder and renames it (`writeFileAtomic` in `@dg/common/node`). The file mode
  is `0600`.
- **Lock.** A tick takes `track.lock` in the same folder before it reads state, using the stale-aware pid lock the phone store uses
  (`pkg/dg-agent/src/phone/file-lock.ts`, hoisted to `@dg/common` when a second package needs it). `add` and `remove` take the same lock.
  A pass has a 120 s deadline and runs at most 4 fetches at a time, one per host. The lock heartbeats while the pass runs, as the phone
  lock does, so the 30 s stale limit never breaks a live pass. A fetch that outlives the deadline counts as a failure for its entry.
- **Version.** An unknown higher `version` makes every verb exit 1 and leave the file alone. A lower version is migrated on write.

### Adapters

An adapter is a pure module: `fetchPlan(entry, state) -> Request[]`, `parse(responses) -> {components: Observation[], incidents: Incident[]}`.
The runner owns HTTP, caps, timeouts, conditional GET and retries, so an adapter never touches the network. An `Observation` is
`{id, name, status, raw}` and an `Incident` is `{id, title, status, components, url?}`.

Findings from curl on 2026-12-10 (no authentication):

| Adapter | Endpoint | What it returns | Validators |
|---|---|---|---|
| `statuspage` (Twilio, Atlassian) | `https://status.twilio.com/api/v2/components.json`, `.../incidents/unresolved.json` | 200 JSON. `components` is 87 KB, with `page`. Unresolved incidents carry `name`, `status`, `impact`, `shortlink`, `components`. | `ETag`, weak. `cache-control: max-age=10`. |
| `statuspage` (HashiCorp, incident.io) | `https://status.hashicorp.com/api/v2/components.json` | 200 JSON, 13 KB, 62 components, no `page` key. HCP Terraform is `01K7FBWXHZSMHNQWYKSQFKHVHN` at index 53, `page_id` `01K7FBWXHZPP52EWA3EGJ2SNVA`. | None. `cache-control: max-age=0, must-revalidate`. |
| same | `.../components/<id>.json` | 404. Read the whole list and match by `id`, never by index. | n/a |
| same | `.../incidents/unresolved.json` | 404. `.../summary.json` has the same unresolved `incidents` array, and `.../incidents.json` has recent ones. | n/a |
| `statusio` (GitLab) | `https://api.status.io/1.0/status/<page_id>`, also served as `https://status.gitlab.com/1.0/status/<page_id>` | 200 JSON, 11 KB. `result.status_overall`, `result.status[]` (23 components with `id`, `name`, `status`, `status_code`, `containers[]`, `updated`), `result.incidents[]`, `result.maintenance.{active,upcoming}`. | None. CloudFront caches it. |
| same | `https://status.gitlab.com/api/v2/components.json` | 404. GitLab's page is a status.io page, not Atlassian. The page id `5b36dc6502d06804c08349f7` is in the page HTML, and the preset stores it. | n/a |
| same | `https://status.gitlab.com/pages/<page_id>/rss` | 200 RSS, 16 KB, `ETag`. Held back as a fallback. | `ETag` |
| `aws-health` | `https://health.aws.amazon.com/public/currentevents` | 200, 231 KB, a JSON array of current events. The body is **UTF-16 with a BOM** even though the content type says JSON, so it must be decoded by BOM, not as UTF-8. | None. |
| same | `https://health.aws.amazon.com/public/events` | 200, similar encoding. A past events list. Not used in v1. | None. |

- **`statuspage`.** Status words are `operational`, `degraded_performance`, `partial_outage`, `major_outage`, `under_maintenance`,
  and `full_outage` on incident.io pages. The adapter reads `components.json`, and fetches `unresolved.json` (else `summary.json`)
  only when a change is about to be confirmed, to name the incident. Twilio and HashiCorp both answered these endpoints.
- **`statusio`.** `status_code` is 100 for operational, 200 planned maintenance, 300 degraded, 400 partial service disruption, 500
  service disruption and 600 security event. That list is from memory of the status.io API docs and was not re-checked. The live capture saw
  only 100, so the other codes stay unverified until a recorded incident exists. A component id may be a top-level service id or one container id.
- **`aws-health`.** Each event has `arn`, `region_name`, `service`, `service_name`, `status`, `summary`, `date`, `event_log[]`
  (`timestamp`, `summary`, `message`, `status`) and `impacted_services`, a map keyed by `<service>-<region>` with `service_name`,
  `current` and `max`. A component id is that key, for example `ec2-us-east-1`. A key present in `currentevents` has the status of its
  `current` code. A key that is absent is `operational`, so recovery is the key leaving the feed. Status codes seen were `"1"` and
  `"3"`. A mapping of `0` normal, `1` informational, `2` performance issue and `3` disruption is a guess until a second source
  confirms it.
- **Interface.** A new provider is one file plus a fixture directory. The registry maps the provider name to the adapter. Sentry issue
  checks are out of scope for v1. They would be a later adapter with the same interface.
- **Presets.** A preset is a built-in row `{name, provider, url, components, page_id?}` such as `hashicorp/hcp-terraform`,
  `twilio`, `gitlab/ci-cd` and `aws/us-east-1`. A preset never holds a secret.

### Noise control

- **Conditional GET.** Send `If-None-Match` and `If-Modified-Since` when stored. A 304 counts as a successful fetch with no change. Only
  Atlassian pages sent a validator, so HashiCorp, status.io and AWS fetch in full each time. The 231 KB AWS document is about 66 MB a day
  at 5 minutes, which is acceptable for one entry.
- **Timeouts and caps.** 10 s to connect, 20 s total, a 2 MiB body cap that stops the read, and at most 3 redirects.
  Each redirect must be `https://` and on the same registrable domain.
- **Confirm.** The default `--confirm 2` needs the same new status on 2 ticks in a row. A flap of one tick is never sent.
- **One message per change.** A confirmed change sends one message per subscriber with the component name, old status, new status, the
  incident title when the adapter has one, and the source URL. A change to `operational` sends one recovery message. Two components
  that change on the same tick are two messages, not one digest.
- **Failures are not outages.** A failed fetch does not touch `confirmed`. After `failures >= 3` the entry sends one
  "status page unreachable" message and sets `unreachable_sent`. The next success sends one "reachable again" message and clears it.
- **Auto-remove.** With `--remove-on-recovery`, the entry is deleted after all of its components are `operational` and every recovery
  message was accepted. A message that was not accepted keeps the entry, so no recovery is lost.
- **Priority.** A subscriber's `PRIORITY` picks the message class. `recovery` sends the recovery message as `priority` and every other
  change as an FYI. `always` sends every change as `priority`. `never` sends FYIs only. The class is the first token of the text,
  `[track priority]` or `[track fyi]`, so forwarders need no schema change.

### Delivery

`dg track` hands each message to a sender with one function, `send(target, text) -> accepted | refused`. There are two targets.

- **`+handle` or `+handle/ext`.** This calls the phone's `say` path, as `dg agent phone text` does. It signs with the contact's key, so
  the contact must already exist. A tick may be a child of the listener, and `phoneSay` ends with `restartStaleListener`, which signals a
  drifted listener. The track sender therefore calls `say` with listener restart switched off, so a tick never signals its parent.
  Accepted means the same thing it means for `text`: at least one relay did not reject the wrap.
- **`/ext` (the machine's own number).** Open question 1 asked whether `text` can reach an extension of the sender's own number.
  The code says no. `phoneSay` resolves the handle with `findContactByHandle` and throws `no contact +<handle>` when there is none,
  and a machine has no contact for itself. Even with one, the send stores the row as `direction: "out"` with `read_at` set, so it never
  appears as unread for the target extension. The decision is to write the local unread queue: `dg track` inserts one row with
  `direction: "in"`, a new system sender `track`, the target `ext` and the message text, through `PhoneDb.addMessage`. `addPhoneNotice`
  (`pkg/dg-agent/src/phone/store.ts`) already does this for sender `phone`. A row from `track` is not handed to `--on-message`, like a
  `phone` row. `phone unread --as <ext>` then shows it. The row id is `track-<entry id>-<component>-<change time>`, so a retried
  send is idempotent through `INSERT OR IGNORE`.

An agent that is reached by forwarding is a `/ext` subscriber. A forwarder (a watchdog, or a hook that polls `unread --as <ext>`)
reads the row, and wakes the agent with the class the text names. `track` never wakes an agent itself. A subscriber behind a
phone handle needs no forwarder. The phone message is the wake.

### Security

- No secrets, no AI call and no shell. The adapters read only public JSON, XML and text.
- Only `https://` URLs, checked on `add` and on every redirect. A private, loopback or link-local address is refused.
  The check runs on the resolved address at connect time, for the first request and for each redirect, so a hostname that resolves to one is refused too.
- Response size is capped. A parser reads known keys and ignores the rest. Incident titles and messages are data: they go into
  notification text and never into a command, a path or a prompt. Text longer than 500 characters is cut.
- Request pacing: a 300 s minimum `interval_s`, the 300 s due floor, jitter of 0 to +25%, and at most one in-flight fetch per host.
  A 429 or `Retry-After` backs the host off for that long and counts as a failure.
- A subscriber extension must match the phone name rule `^[a-z0-9][a-z0-9-]{0,31}$`.
- The `User-Agent` is `dg-track/<version>`, with no hostname or user name.

### Testing

- Each part runs alone as a mise task: `track:parse` (adapters against fixtures), `track:diff` (the state machine), `track:state` (atomic
  write, lock, version) and `track:tick` (end to end with a fake fetch and a fake sender).
- Fixtures are recorded responses under `pkg/common/fixtures/track/<provider>/`. One normal capture per provider, one with an outage,
  one empty AWS feed, one UTF-16 AWS body and one 404 for the HashiCorp per-component URL. A script refreshes them with `--check`, as
  `scripts/phone-fixtures.ts` does.
- The phone sender is mocked. A separate test covers the local queue row against a real `PhoneDb` in a temp home.
- Tests import the real modules, name suites after the code under test, and run under StrykerJS mutation testing, the standing rule
  for dg-ai tests. The diff and state modules need a mutation score the maintainers set in the PR that adds them.
- Docs that ship with the code: `docs/track.md`, a `plugins/dg/skills/track/SKILL.md` with the Flags table and the doctor line, and
  `dg doctor track`.

### Migration

The only watch in use is one entry. It tracks HCP Terraform on `https://status.hashicorp.com`, an incident.io page with a
Statuspage-compatible API. The component is `01K7FBWXHZSMHNQWYKSQFKHVHN`. Its baseline today is `full_outage`. The per-component URL
returns 404, so the adapter reads the full list and matches by id.

| Today | With `dg track` |
|---|---|
| A platform event-source poll, about every 15 minutes, no AI. | `dg track tick` every 5 minutes. |
| On recovery to `operational`: a priority message to two bots and one line to the owner, then the watch deletes itself. | `--to /bot-a:recovery --to /bot-b:recovery --to <+owner>:recovery --remove-on-recovery`. |
| On any other change: a non-priority FYI to both plus a line to the owner. The watch keeps running. | The same subscribers get `[track fyi]`. |

The command is `dg track add hashicorp/hcp-terraform --to /bot-a:recovery --to /bot-b:recovery --to <+owner>:recovery --remove-on-recovery`, where `<+owner>` is
the owner's phone handle.
The first fetch records `full_outage` as the baseline, so nothing is sent until the page changes. After one confirmed tick of both
paths running side by side, the owner removes the old poll. The two bot subscribers are agents behind a forwarder, so they are `/ext`
targets. Alerts meant for the owner go to his phone handle, a `+handle` target (decided, open question 3).

Sentry issue checks stay where they are. They are out of scope.

## Consequences

- A status watch costs one HTTPS request per entry every 5 minutes and no tokens. An agent wakes only on a confirmed change.
- Alerts arrive after at least 2 observations, so roughly 5 to 10 minutes after the page changes, plus the page's own delay. A one-tick
  flap is dropped on purpose.
- Every adapter depends on a vendor's unpublished shape. AWS's UTF-16 body and the incident.io 404s show how often that breaks. The
  recorded fixtures and a `parse` that returns `unknown` for a status word it does not know keep a change from becoming a crash.
- The local queue adds a second sender value (`track`) to `messages`, which the `phone status` notice and unread views must filter
  without breaking the `sender === "phone"` checks.
- Tick state is separate from `phone.db`, so a tracking bug cannot corrupt the phone store.
- A tick that runs under the listener is a child process, so each tick costs a process start every 5 minutes.

## Diagram

```mermaid
sequenceDiagram
  participant T as caller (listener, cron, systemd, dg job)
  participant K as dg track tick
  participant S as track.json
  participant A as adapter
  participant P as status page
  participant D as delivery
  T->>K: every 5 min, jittered
  K->>S: lock, read
  loop each due entry
    K->>A: fetchPlan(entry)
    K->>P: GET (If-None-Match)
    P-->>K: 200 or 304
    K->>A: parse(responses)
    K->>S: update pending, confirmed, failures
  end
  K->>D: one message per confirmed change
  D-->>K: accepted or refused
  K->>S: atomic write, unlock
```

## Other options

- **Keep the AI routine.** It works, and it spends tokens on every check that finds nothing.
- **Put the schedule in `dg job` only.** `dg job` needs the daemon. A machine with only the phone listener has no daemon. `dg job` stays
  a supported caller.
- **Store entries in `phone.db`.** It reuses the lock and the migrations, but it ties tracking to the phone schema (v10) and to the
  native listener's strict gate, and a tracking bug could corrupt the phone store.
- **One per-vendor script.** Cheaper for one vendor, and it forks at the second. The adapter interface keeps one runner.
- **Per-subscriber digests.** Fewer messages in a storm, but a merged message hides which component recovered. One message per change
  is kept, and a storm cap is open question 5.
- **Send to `/ext` through a relay self-wrap.** It needs the machine to admit its own key and a new "own number" contact. The local queue
  needs neither.

## Open questions

Questions 3 and 6 are decided and moved into the decision text. The numbering of the others is unchanged.

1. **Own-number delivery.** Is the local queue row (sender `track`) acceptable, or should the phone gain a first-class `phone note
   --as <ext>` verb that `track` calls? The first needs no phone change beyond a sender constant.
2. **Child process or in-process tick.** A child costs a process start every 5 minutes and keeps adapters out of the native listener.
   An in-process tick saves that start, but it needs a C# port of the runner, which ADR 0067 does not scope.
4. **AWS component ids.** `currentevents` lists no component when nothing is wrong, so `aws/us-east-1` cannot list valid ids from it.
   Do we ship a static service list, scrape `https://health.aws.amazon.com/health/status`, or accept any `<service>-<region>` the user
   types and warn when it has never been seen?
5. **Storm cap.** After how many messages in one tick (suggested: 5) should a subscriber get one summary instead?
7. **status.io codes.** Are codes 200 to 600 as documented? A recorded incident fixture is needed before the adapter ships.
8. **Recovery confirm.** Should a recovery need the same 2 ticks as an outage, or be sent on the first `operational` observation?

### Decided

- **3. The owner's line: decided.** Alerts meant for the owner go to his phone handle, a `+handle` target. See Migration.
- **6. Jitter and the 5 minute minimum: decided.** No entry is ever fetched less than 300 s after its previous fetch. The due floor is
  300 s, and jitter only adds time (300 to 375 s, 0 to +25%). The earlier due floor, which allowed a fetch sooner than 300 s, is rejected. See Scheduling.
