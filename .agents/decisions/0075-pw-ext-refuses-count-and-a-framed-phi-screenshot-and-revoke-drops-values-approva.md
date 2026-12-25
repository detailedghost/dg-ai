---
covers: ["pkg/extension/lib/background/pw-ext.ts","pkg/extension/lib/background/phi-hidden.ts","pkg/extension/lib/background/pw-verbs/input.ts","pkg/extension/lib/features/pw-ext-page.ts","pkg/common/src/phi-sites.ts","pkg/skills-cli/src/snipe/run.ts","pkg/extension/lib/background/session-control.ts","pkg/extension/lib/background/site-allow-prompt.ts"]
---

[ADR 0075](../../docs/adr/0075-pw-ext-refuses-count-and-a-framed-phi-screenshot-and-revoke-drops-values-approva.md)

- Put `count` in `PAGE_DATA_VERBS`. A PHI site refuses it like `snapshot`.
- Check the frames of the tab for a PHI site before a screenshot and after the capture; refuse and drop the image. Never refuse for a frame that is only not approved.
- `dropAllSites` and `dropSite` also remove `pwExtValues:` entries.
- On a PHI site, hide titles, addresses and element names. `hidesPage` in `pw-ext.ts` is the one check (config list, then session flag; a failed check hides). `pageLines`, `tabListing` and `dialogLine` print the origin and `PHI_HIDDEN`. The page scripts (`pwExtPageAction`, `pwExtInputAction`) take `PHI_HIDDEN` as an extra last argument, only for a PHI page, and name elements by role.
- Never add a field to the wire for this. The extension decides.
- `dg snipe` stops with `phi-site` when `current` answers with the hidden title (`PHI_HIDDEN` in `pkg/common`).
