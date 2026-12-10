# The native phone listener runs roster exchange

Status: Accepted
Date: 2026-12-10
Topic: Platform

Related: [ADR 0067](0067-the-phone-listener-runs-native.md) (this record replaces its roster-on fallback),
[ADR 0058](0058-dg-moves-to-c-nativeaot-in-stages.md).

## Context

- ADR 0067 moved `dg agent phone listen` to C# but kept the Bun listener whenever roster exchange was on.
  Roster exchange is on by default, so a default install never ran the native listener.
- The roster protocol itself (kind 25018 parse, apply, hold, push planning) was already in `Dg.Phone`. What
  stayed in Bun was local agent discovery and the creation of agent identity keys.

## Decision

- The native listener runs with roster exchange on or off. `PhoneListenCommand.Eligible` no longer reads the
  roster setting.
- Agent discovery moves to `Dg.Phone/Discovery`. It reads Claude Code session files, the Codex
  `session_index.jsonl`, Grok agent files and the dg session files and daemon rows, with the same name rules,
  24 hour window and caps as `pkg/dg-agent/src/phone/names.ts`.
- Agent identity keys are made as `ensureKey` makes them: a file key in `phone.db` with no dg session, and a
  `phone-friend/agent-<handle>/nostr-key` credential with one, written with creator `dg phone`.
- Golden fixtures under `pkg/common/fixtures/phone/names` and `receive/listener.json` come from the Bun code.
  The C# tests and the Bun specs read them.
- The `listener` RAM and size budgets do not move.

## Consequences

- A default install runs the native listener when the other ADR 0067 conditions hold.
- Discovery uses the home directory, the sessions directory and the daemon database. The C# daemon port needs
  the same session reads and can share them.
- Local-time ISO strings without an offset and the legacy date formats that `Date.parse` accepts are not
  parsed. A session file that carries one is treated as having no time, which keeps it on the roster.
- Names that tie on activity compare with ASCII collation, as ICU does. A name with a non-ASCII letter that ties
  compares by ordinal.

## Diagram

```mermaid
flowchart LR
  A[dg agent phone listen] --> P{db v10, store key, no other listener}
  P -- no --> B[dg-core Bun listener]
  P -- yes --> L[C# listener]
  L --> D[Discovery: Claude, Codex, Grok, dg]
  D --> R[Roster push and apply]
```

## Other options

- Keep discovery in Bun and have the native listener call it. This needs the Bun runtime in the listener, which
  is the cost ADR 0067 removed.
