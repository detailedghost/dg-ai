# Phone FastPass and latency — Initial Notes

## Purpose
Cut send→agent-sees-it latency for `dg phone`. Let same-machine agents (two Claude sessions, Claude + Codex) talk without a public relay round trip, while remote members (other machine) stay on Nostr in the same room. Source: `arch` review, 2026-12-10.

## Owner
The local C# port agent (stage 2 of ADR 0058, spec 031). Port where noted; keep the Bun twin in step until `text`/`watch` move native.

## Done in the PR that added this file (Bun, `pkg/dg-agent/src/phone/`)
- #1 `watch --until-message`; 250 ms tick reads `PRAGMA data_version` (`PhoneDb.dataVersion`), full read on 2–8 s jitter and at the bound. `commands.ts` `phoneWatch`, `WATCH_TICK_MS`.
- #2 `publish(..., { firstOkGraceMs, firstOkFrom })`: return `FIRST_OK_GRACE_MS` (750) after the first OK from a recipient relay (inbox ∪ card; `outgoingRelays().recipient`); silent relays → unconfirmed `grace`, no REQ-by-id. No such OK → old full wait + REQ. Used by `text` 1:1 and group only; `accept`, roster, presence, ping unchanged. `fanoutThread` sends `FANOUT_CONCURRENCY` (4) members at once.
- `watch` takes the write lock (`takeUnreadFor`) only after a read-only `unreadFor` finds rows.
- Ratified: "delivered" = first relay OK per recipient; others best-effort.
- C# port note: `Relay/RelayPublisher.cs` has no first-OK mode; add it when `text` goes native. `watch` is Bun-only today.

## Remaining, ranked (latency gain per effort)
3. **Same-machine FastPass (M, reversible, no wire change).** Recipient npub held by this phone (roster agent or extension sharing `phone.db`) → hand the wrap to the same admission + store path (`receive.ts` / `Receive/InboxPipeline.cs`, `AddMessage`), skip relays. Stored id stays the wrap id (engineering.md 2026-12-08) so a relay copy dedups. Mixed rooms: local members direct, remote members wrapped as today.
4. **Hook delivery into Claude/Codex (M, reversible).** Opt-in `phone` hook per ADR 0026: UserPromptSubmit/PostToolUse injects unread rows for this agent's ext via `pushFrame` (`push.ts:31`); Stop hook blocks while a row addressed to this agent waits. Codex: same hooks.json shape (docs/hooks.md). PHI rows → placeholder only. Keep the "tell the human first" rule (safety.md). Needs ratify item A.
5. **Per-send overhead (S).** Skip `listenerDrift`/`loadAllKeys` when pid record version + key fingerprint match (`commands.ts` `restartStaleListener`, `listener.ts` `listenerDrift`). Listener pre-warms kind 10050 lookups so `text` never waits the 2 s bound (`delivery.ts` `INBOX_RELAY_LOOKUP_MS`).
6. **Listener publishes for `text` over a Unix socket (M).** 0600 socket under phoneRoot, same-user check (SO_PEERCRED / platform equivalent), NDJSON frames; `text` sends the signed wrap, listener publishes on its warm sockets. Not gRPC (binary size → RSS, ADR 0067 budgets). Not the daemon WebSocket (couples phone to daemon uptime; file-mode keys and Grok Bots run daemonless). Do after measuring #1/#2 with per-relay `elapsed_ms`.
7. **Private/LAN relay (S code, M ops).** `canonicalRelay` (`delivery.ts:47`) is wss-only. Opt-in `ws://` for loopback and private ranges; self-hosted relay first on the card (`number --relay`).
8. **Rooms (M).** `group new '#x' --machine +box` from a roster; designated-responder tag honoured by #4; NIP-17 `e` reply tags. Mixed local+remote falls out of #3.
9. **Native `text` + native listener by default (L).** Port agent discovery so roster-on installs stop falling back to Bun (docs/phone.md:266, :286); route `text` through `RelayPublisher`. Mostly RAM and startup.
10. **Direct LAN channel via mDNS keyed by Nostr keys (L, one-way door).** Defer. If built: send identical wrap bytes both paths so wrap-id dedup holds.

## Sequencing
#3 → #4 (after ratify A) → #5 → #6 if measurements show cold dials dominate → #7 → #8 → #9. #10 deferred.

## Open (⚑ RATIFY with the human before building)
- A. Hooks vs the pinned "Session push is not supported" line (`phone-skill.spec.ts:233`). The failed spike only tried the session messaging socket, never hooks. Rec: allow hooks, keep the socket ban.
- B. Same-machine sends skip relays fully (no relay copy)? Rec: skip; same-user boundary already exposes `phone.db`.
- C. Local IPC transport. Rec: UDS on the listener; not daemon WS, not gRPC.
- D. Allow `ws://` relays? Rec: opt-in, loopback + private ranges only (`p` tag visible on LAN).
- E. New rumor tags (`dg-turn`, `e`). Wire format, one-way door. Rec: `e` yes; name `dg-turn` with care or keep the responder in message text.
- F. Direct LAN protocol (#10). Rec: defer until #3/#6/#7 measured.

## Must not regress
- NIP-17 wrap shape; dedup by wrap id; admission gates; PHI rules and `dg-phi` placeholders; peer text framed as untrusted.
- Exit codes: group `text` exits 0 only when every other member has ≥1 confirmed relay.
- RAM budgets (ADR 0067) and the no-JIT rule (ADR 0056/0057).
