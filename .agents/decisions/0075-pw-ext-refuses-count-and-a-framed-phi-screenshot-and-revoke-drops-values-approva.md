---
covers: ["pkg/extension/lib/background/pw-ext.ts","pkg/extension/lib/background/phi-hidden.ts","pkg/extension/lib/background/phi-gate.ts","pkg/extension/lib/background/inject-guard.ts","pkg/extension/lib/background/pw-verbs/input.ts","pkg/extension/lib/features/pw-ext-page.ts","pkg/common/src/phi-sites.ts","pkg/skills-cli/src/snipe/run.ts","pkg/extension/lib/background/session-control.ts","pkg/extension/lib/background/site-allow-prompt.ts","pkg/extension/lib/background/daemon-link.ts","pkg/extension/lib/background/frames.ts","pkg/extension/lib/background/pw-verbs/page.ts","pkg/extension/lib/background/pw-verbs/pointer.ts","pkg/extension/lib/background/pw-verbs/navigation.ts","pkg/dg-daemon/src/server/pw-ext.ts","native/src/Dg.Daemon/Relay/RelayReducer.cs","native/src/Dg.Daemon/Relay/RelayFrames.cs"]
---

[ADR 0075](../../docs/adr/0075-pw-ext-refuses-count-and-a-framed-phi-screenshot-and-revoke-drops-values-approva.md)

- Put `count` in `PAGE_DATA_VERBS`. A PHI site refuses it like `snapshot`.
- Check the frames of the tab for a PHI site before a screenshot and after the capture; refuse and drop the image. Never refuse for a frame that is only not approved.
- `dropAllSites` and `dropSite` also remove `pwExtValues:` entries.
- On a PHI site, hide titles, addresses and element names. `hidesPage` in `pw-ext.ts` is the one check (config list, then session flag; a failed check hides). `pageLines`, `tabListing` and `dialogLine` print the origin and `PHI_HIDDEN`. The page scripts (`pwExtPageAction`, `pwExtInputAction`) take `PHI_HIDDEN` as an extra last argument, only for a PHI page, and name elements by role.
- Never add a field to the wire for this. The extension decides.
- `dg snipe` stops with `phi-site` when `current` answers with the hidden title (`PHI_HIDDEN` in `pkg/common`).
- Keep the PHI flag in `storage.local` per session and per group key. Remove session flags in `siteAllow.forget`, group flags with `dropGroup` where `dropKeptSites` runs, and sweep orphans in `releaseGone(listed, groupKeys)`. Never remove on a failed read. `dropSite` and `dropAllSites` keep flags.
- The daemon merges `pw.phi_sites` into each request (`prepare` in `pkg/dg-daemon/src/server/pw-ext.ts`, `Prepare` and `MergedPhiSites` in `RelayReducer.cs`, lazy `MessageFacts.PwPhiSites`). The caller can only add. Unreadable config refuses.
- `moduleVerb` pins `tabId` to the checked tab. Input, pointer and navigation check the allowed site at that tab.
- One `PhiGate` (`phi-gate.ts`) per request holds the PHI state. `guardedInject` needs it with the address of the page or frame, and asks it before the approval check and the live tab check, which stay last. The handler asks it again before each reply. `gate.revoked()` is synchronous and is the last check for a revoke. Never call `executeScript` or `sendCommand` for a verb outside `guardedInject`, and add no second PHI check in a verb. A new verb needs a row in `phi-gate.spec.ts`; the test fails without it.
- Use `PHI_BROWSER_FAILED` for browser error text on a PHI page or an unknown state. Use `PHI_FLAGGED_DURING` when a flag arrives while a request runs.
