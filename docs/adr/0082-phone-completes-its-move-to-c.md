# Phone completes its move to C#

Status: Accepted (implemented in stages; no stage has landed yet)
Date: 2026-12-22
Topic: Platform

Amends: [ADR 0058](0058-dg-moves-to-c-nativeaot-in-stages.md) for phone only (its parity-fixture rule).
Related: [ADR 0067](0067-the-phone-listener-runs-native.md) (the native listener, the first part of the phone move),
[ADR 0069](0069-the-native-phone-listener-runs-roster-exchange.md) and
[ADR 0071](0071-one-dg-db-with-field-encryption-and-an-age-post-quantum-key.md) (`dg.db`).

## Context

- Only `dg agent phone listen` is native today (ADR 0067). Every other phone verb starts a Bun process, and each
  `watch` polls `phone.db` every 250 ms.
- ADR 0058 requires a parity fixture for every native command, and the same fixture also runs through the Bun dg. That
  rule needs the Bun phone code to stay in the tree for as long as the fixtures run.
- Phone needs a local socket, a direct link between machines and several verbs that only the native code can serve. A
  few results of the native code then differ on purpose from Bun, so a strict parity run cannot stay a gate.
- The Bun side still owns three things that native code must take over before the Bun phone code can go: the 10 phone
  schema steps in `migrate.ts`, the phone-friend conversion, and the phone part of the layout move.

## Decision

Phone completes its move to C#. All phone verbs, the phone schema steps, the phone-friend conversion and the phone
layout move run in `native/src/Dg.Phone` and `Dg.Core`, inside the one `dg` binary. The Bun phone code is removed.

### Part 1: frozen fixtures replace the parity run

- Bun makes the golden fixtures once, before the verbs move. They are frozen: they are never remade by native code.
- Until the cut-over PR, both checks run: the native verb against the frozen fixture, and the Bun parity run.
- From the cut-over PR, the frozen fixtures are the only phone check. The Bun parity run for phone ends, and the
  fixture makers under `scripts/` go with it.
- A result that differs from Bun is allowed only when it has a row in the table of Part 2. A difference with no row is a
  bug.
- This changes the rule "every native command keeps a parity fixture that also runs through the Bun dg" of ADR 0058 for
  phone. Other command groups keep the rule.

### Part 2: the difference table

One row for each difference. `Decision` is the number of the program decision behind the row. `Type` says what a
reader can see: `output` (verb output or exit code), `row` (a `phone.db` row), `timing`, or `none`.

| Id | Decision | Verb | Difference | Type |
| --- | --- | --- | --- | --- |
| D1 | 6 | `text` | `text` prints `via` for each member | output |
| D2 | 6 | `text` | A direct `OK` is a confirmed delivery: exit code 0 and a kept `out` row with no relay OK | row (Bun cannot reach this case) |
| D3 | 8 | `unread`, `watch` | `unread --as` and `watch --as` show a room `out` row of another local extension, and write an `ext_reads` row for it | output and row |
| D4 | 9 | `unread`, `messages`, `watch` | Reads sort by `ts`, then `rowid` (Bun: `ts`, then `id`) | output |
| D5 | 12 | `watch` | `watch` prints a row that the listener stored at once, not at the next 250 ms tick | timing |
| D6 | 7 | `link`, `status`, `group show` | The verb `link` and the link fields of `status` and `group show` do not exist on the Bun path | output |
| D7 | 2 | listener | The Bun listener drops kind 25019. The native listener answers when both sides opted in. No row in each case | none |
| D8 | 24, 25 | `text` | With a listener, a wrap to a key of the same machine is stored locally and goes to no relay. `text` prints `via: local` and exits 0 with no relay OK | output and row (Bun cannot reach this case) |
| D9 | 23 | `text` | The native client answers a NIP-42 challenge. On a relay that gives a proven key other limits, a native send can pass where a Bun send is refused | output and row (on such a relay only) |

A new difference needs a new row in a new linked record. Do not edit an accepted row.

### Part 3: C# owns the schema, the conversion and the move

- C# runs the 10 `phone.db` schema steps (decision 10). It sets no version floor and starts no Bun one-shot for phone.
- C# runs the phone-friend conversion.
- C# runs the phone part of the layout move and its copy checks (decision 17). The Bun mover entries for phone leave in
  the same change.
- The cleanup PR removes the Bun phone code and the `covers` of ADR 0034 that name it.
- Until the cleanup PR, a phone verb that is not native yet returns `NotNative`, and dg-core runs it. This keeps each PR
  safe on master.

## Consequences

- A reader sees every place where native phone differs from Bun in one table, and each row names its verb.
- The phone verbs stop paying a Bun start. `watch` shows a stored row at once.
- Bun can no longer vouch for phone behavior after the cut-over. The frozen fixtures must be right when they freeze.
- The Bun `migrate.ts` steps for phone and the Bun phone-friend conversion stop being the source of truth. A later
  schema step lands in C# only.
- Later records and rule changes (ADR 0067, ADR 0036 and ADR 0034 `covers`) link here instead of restating the table.

## Diagram

```mermaid
flowchart LR
  B[Bun makes golden fixtures] --> F[frozen fixtures]
  F --> S[both checks run: native vs fixture, Bun parity]
  S --> C[cut-over: fixtures only]
  C --> R[cleanup: Bun phone code removed]
```

## Other options

- Keep the Bun parity run for phone until the end: every difference in the table would fail it, and the Bun phone code
  could never leave.
- Remake the fixtures from native code: a fixture would then prove only that native code matches itself.
- Keep a Bun one-shot for the phone schema steps: it keeps Bun on the start path of every old home.
