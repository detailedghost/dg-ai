---
covers: ["native/src/Dg.Phone/**","native/tests/Dg.Phone.Tests/**","pkg/common/fixtures/phone/**"]
---

[ADR 0075](../../docs/adr/0075-phone-completes-its-move-to-c.md)

- For phone, frozen golden fixtures made by Bun replace the Bun parity run after the cut-over PR. Before it, both checks run.
- Never remake a frozen phone fixture from native code.
- A native phone result that differs from Bun needs a row in the difference table of ADR 0075. Add a new row in a new linked record; never edit an accepted row.
- C# owns the 10 phone schema steps, the phone-friend conversion and the phone layout move. Add no Bun one-shot for phone and no version floor.
- A native phone verb returns `NotNative` for input it does not handle yet, so dg-core runs the command.
