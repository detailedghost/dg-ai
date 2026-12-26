---
covers: ["pkg/extension/lib/background/phi-allowance.ts","pkg/extension/lib/background/phi-indicator.ts","pkg/extension/lib/background/pw-ext.ts","pkg/extension/lib/background/proto.ts","pkg/extension/lib/background/recording.ts","pkg/extension/lib/features/demo-recorder.ts","pkg/extension/lib/features/popup.ts","pkg/skills-cli/src/demo/phi.ts","pkg/skills-cli/src/proto/cli.ts"]
---

[ADR 0077](../../docs/adr/0077-phi-capture-is-blocked-by-default-and-only-the-person-can-allow-it-in-the-popup.md)

- Give a PHI allowance only from the popup page, through `registerPhiAllowance` in `phi-allowance.ts`. Add no CLI verb, daemon frame, config key, page message or Web MCP tool that sets it.
- Keep it in `storage.session` only, for one exact origin. A failed read means no allowance. Never copy it to `storage.local`, a group key or a grant.
- Decide a pw read, hide or lookup in `phiDecision` (`pw-ext.ts`), and a capture path in `captureRefusal` (`phi-allowance.ts`). Add no second check.
- A capture path must refuse before it starts, and drop its result when the allowance ends or the page moves to a PHI site.
- Local mode has no allowance. Do not add one.
