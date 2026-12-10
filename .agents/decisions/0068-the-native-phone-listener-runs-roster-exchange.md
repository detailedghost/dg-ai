---
covers: ["native/src/Dg.Phone/Discovery/**","native/src/Dg.Phone/Keys/KeyEnsurer.cs","native/src/Dg.Phone/Receive/Roster*.cs","native/tests/Dg.Phone.Tests/Discovery/**","scripts/phone-names-fixtures.ts","pkg/common/fixtures/phone/names/**"]
---

[ADR 0068](../../docs/adr/0068-the-native-phone-listener-runs-roster-exchange.md)

- The native phone listener does not fall back to Bun for roster exchange. Keep `Eligible` free of the roster setting.
- Port a change to `pkg/dg-agent/src/phone/names.ts` or `roster.ts` into `Dg.Phone/Discovery` or `Receive/Roster*.cs`, then run `bun scripts/phone-fixtures.ts` and commit the fixtures.
- Treat every roster entry as untrusted: validate the handle and npub, cap at 16, refuse more than 64, and accept only from a directly paired contact.
- Make agent identity keys as `ensureKey` does, and send creator `dg phone`, not `dg phone vault`.
- Read session and agent files only when they are regular files under their size cap, never through a symlink.
