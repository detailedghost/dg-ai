# Bun and native phone show the same room rows of other agents

Status: Accepted
Date: 2026-12-26
Topic: Platform

Related: [ADR 0075](0075-phone-completes-its-move-to-c.md) (this record ends row D3 of its difference table).

## Context

- One machine can run several agents on one phone. A message that one agent sends to a room is an `out` row that names
  the agent in `peer_ext`.
- Row D3 of ADR 0075 let native `unread --as` and `watch --as` print such a row for the other agents. Bun did not.
- `messages --as` did not follow D3 in either runtime. It said `read: true` for each `out` row, so a person saw a row
  as read in `messages` and then saw it as new in `unread`.

## Decision

Both runtimes use one rule for a room row that another agent on this machine sent.

- `unread --as <ext>` and `watch --as <ext>` print it one time and write an `ext_reads` row for `<ext>`.
- `messages --as <ext>` takes its `read` field from that `ext_reads` row.
- It does not end `watch --until-message`.
- The shared view and the agent that sent it never see it as unread.

Row D3 is no longer a difference. The Bun generator made the read fixtures again, and they now hold the rule.

## Consequences

- The read state of a room is the same in each view and in each runtime.
- An agent that falls back to Bun now sees room messages that it missed before.
- The other rows of the ADR 0075 table do not change.

## Diagram

```mermaid
flowchart LR
  A[agent A sends to a room] --> R[out row with peer_ext A]
  R --> M["messages --as B: read false"]
  R --> U["unread --as B prints it"]
  U --> E[ext_reads row for B]
  E --> N["messages --as B: read true"]
```

## Other options

- Keep D3 and fix only native `messages`: the two runtimes would then differ in one more verb.
- Remove the rows from native `unread`: agents in one room would again miss each other's messages.
