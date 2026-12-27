---
covers: ["native/src/Dg.Phone/Store/PhoneDb.Reads.cs","native/src/Dg.Phone/Read/**","pkg/dg-agent/src/phone/db.ts"]
---

[ADR 0080](../../docs/adr/0080-bun-and-native-phone-show-the-same-room-rows-of-other-agents.md)

- A room `out` row whose `peer_ext` is another local agent is unread for `--as <ext>` until `ext_reads` holds it. Use the same rule in `unread`, `watch` and `messages`, in Bun and in C#.
- Such a row never ends `watch --until-message`.
- Row D3 of the ADR 0075 table is no longer a difference. Give new read fixtures the status `same` for it.
