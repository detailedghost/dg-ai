# C# stage 2, part 1: the phone listener in C# — Initial Notes

## Purpose
Port the always-on phone listener (dg agent phone listen) from Bun to C# NativeAOT under native/src/Dg.Phone, routed by the front door on by default with a Bun fallback. This cuts the listener RAM from 43-55 MB to about 12-19 MB. It is the first part of stage 2 of the staged C# port (spec 027, ADR 0058); the daemon follows in later bundles.

## Scope
### Included
- Relay loop: subscription kinds 1059 and 21059, catch-up, cursor, ping, reconnect backoff, jittered probe and resubscribe
- NIP-44 v2, NIP-59 and NIP-17 receive with schnorr checks; hand-written ChaCha20 (RFC 8439)
- Admission (contacts, number secret, invites, key move), threads (classify, hold, drop, caps), notices
- phone.db writes at schema v10 only; listener.pid and listener.lock; key and admission watch
- Receipts, ping answers, presence beats, rosters, image fetch and serve, vault key refresh
- The --on-message hook runner and the 30-minute sweep
- Gate: DG_PHONE_NATIVE=0 or [phone] native = false routes to the Bun listener; NotNative fallback when phone.db is not v10 or a legacy migration is pending
- Shared golden fixtures in pkg/common/fixtures/phone made by scripts/phone-fixtures.ts with --check
- CI on 6 RIDs, listener RAM budget gates, release smoke for the opt-out, docs and ADR 0066
### Excluded
- Every other phone command (say, text, invite, accept, open, status and the rest)
- The daemon
- Any phone.db schema change
- Any wire format change
