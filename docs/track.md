# dg track

`dg track` watches RSS 2.0 and Atom feeds. It does not call a model.
Subscriptions live in `track.json` in the dg state directory
(`$DG_HOME/state/track.json` when `DG_HOME` is set).

```text
dg track add <https-url> [--name NAME] [--to IDENTITY] [--every 5m] [--state DIR] [--json]
dg track list [--state DIR] [--json]
dg track remove <id> [--to [IDENTITY]] [--state DIR] [--json]
dg track check [<id>] [--dry-run] [--force] [--items] [--state DIR] [--json]
```

The first successful fetch records the entries it sees and sends nothing.
A later fetch treats an entry as new when its Atom `id`, RSS `guid`, link,
or `sha256:` hash was not stored. An id or link longer than 512 characters
is stored as `sha256:` plus lowercase hex. The file keeps every id from
the current document, then previously seen ids, and stays at 2000 unless
the current document itself is larger.

`--state DIR` selects the directory that holds `track.json`. The default
is the dg state directory.

One `dg track check` runs at a time for a state directory. A second check
exits 2 immediately with `another check is running`.

Requests send `If-None-Match` and `If-Modified-Since` when those validators
were stored. A 304 counts as no change. The connect timeout is 10 seconds.
The 20 second total timeout covers every redirect. A body over 2 MiB is
refused. Redirects stop at three and must stay on `https`. A private,
loopback, link-local, or shared address is refused. Feed fetches do not
use an HTTP proxy, so the connect-time address check pins the feed host.

`--to IDENTITY` records a subscriber and writes a disabled daemon job named
`track-<id>` with `feed: true` and `notify` set to that identity. If the
job write fails, `add` exits 1.

Enable a written job with `dg job enable track-<id>`. A later rewrite of
that job keeps its `enabled` value. The job runs
`dg track check <id> --items --state <stateDir>`, which prints one JSON
object per new entry. The daemon notifies the identity from those lines.
`dg track` does not start the daemon.

`--every` is at least 300 seconds. A plain `dg track check` skips a feed
until that interval has passed. `dg track check <id>` and
`dg track check --force` fetch now. `check --dry-run` fetches and prints
the diff, and writes nothing.

Exit 0 means the pass finished. A failed fetch is still exit 0;
`dg track list` shows the failure count and marks the feed unreachable
after three failures. Exit 1 is a usage or state error. Exit 2 means the
lock was held. A second `check` says `another check is running`.

The status-page adapters in [ADR 0068](adr/0068-dg-track-polls-status-pages-with-no-ai.md)
are a separate source and are not part of this command yet. The job
notification path is the one in [ADR 0049](adr/0049-jobs.md).
