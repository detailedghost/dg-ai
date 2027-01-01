---
name: track
description: Watch RSS and Atom feeds and notify a bot when a new entry appears. Use when someone wants dg track, a feed watcher, or Sentinel subscribed to a feed.
---

# Track

`dg track` fetches RSS 2.0 and Atom feeds. It makes no AI call. The first
successful fetch records every current entry and sends nothing. A later
successful `check` prints entries that were not seen before. Notify happens
only after `--to`, a written job, and `dg job enable`.

The state file is `track.json` in the dg state directory. Seen entry ids, the ETag and Last-Modified are kept there.

First run: the block installs the CLI when it is missing. It prints an upgrade hint when the CLI is too old. Each Bash call works alone:

```bash
dg track --help >/dev/null 2>&1 ||
  "${DG_HOME:-$HOME/.local}/bin/dg" track --help >/dev/null 2>&1 ||
  { { dg --version >/dev/null 2>&1 || "${DG_HOME:-$HOME/.local}/bin/dg" --version >/dev/null 2>&1; } && echo "run dg upgrade"; } ||
  curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh
```

Call `dg` in every later step. If `dg` alone does not answer, also after the bootstrap, call `${DG_HOME:-$HOME/.local}/bin/dg` instead. If the block prints "run dg upgrade", run `dg upgrade`, then run the step again.

If a step fails, run dg doctor track.

## Usage

**Usage:** `/dg:track add <https-url> [--name NAME] [--to IDENTITY]
[--every 5m] [--state DIR] [--json]`

## Flags

| Flag | Short | Effect | Default |
|---|---|---|---|
| `--name` | none | Label stored for the feed. | the host name, then the feed title after the first successful fetch |
| `--to` | none | Notify identity. Writes disabled `track-<id>`. A rewrite keeps `enabled`. | none |
| `--every` | none | Plain-check interval. At least `300s`. `check <id>` and `check --force` fetch now. | `5m` |
| `--json` | none | One JSON document on stdout. | off |
| `--items` | none | One JSON object per new entry, for a feed job. Not with `--json`. | off |
| `--dry-run` | none | Fetch and print the diff. Write nothing. | off |
| `--force` | none | Fetch every feed now. | off |
| `--state` | none | Directory that holds `track.json`. | the dg state directory |

## Commands

Add a feed and subscribe Sentinel. The job stays disabled until enable:

```bash
dg track add https://example.com/feed.xml --name Example --to sentinel --every 15m
dg job enable track-t1
```

`track-t1` is the id from `add`. The job runs
`dg track check <id> --items --state <stateDir>`, and the daemon notifies
`sentinel` when a line is new.

List, check once, and remove:

```bash
dg track list
dg track check
dg track remove t1
```

`dg track remove t1 --to` clears the subscriber and the job, and keeps the feed.

## What a bot receives

`check --items` prints one line per new entry:

```json
{"id":"urn:example","title":"Hello","url":"https://example.com/hello","meta":"Wed, 21 Dec 2026 00:00:00 GMT"}
```

`id` is the Atom id, the RSS guid, the link, or `sha256:` plus a hash when none
of those exist. An id or link longer than 512 characters is stored as that same
`sha256:` form. The daemon stores each `id` once per job and skips a fingerprint
it already has before it notifies.

A feed that fails to load increments its failure count and does not notify.
`dg track list` shows `unreachable` after three failures in a row.

Exit 0 means the pass finished, including a feed that failed to load.
Exit 1 is a usage, job, or state error.
Exit 2 means another `dg track` holds the lock. A second `check` says
`another check is running`.
