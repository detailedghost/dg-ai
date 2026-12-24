---
covers: ["pkg/extension/lib/background/pw-ext.ts","pkg/extension/lib/background/session-control.ts","pkg/extension/lib/background/site-allow-prompt.ts"]
---

[ADR 0075](../../docs/adr/0075-pw-ext-refuses-count-and-a-framed-phi-screenshot-and-revoke-drops-values-approva.md)

- Put `count` in `PAGE_DATA_VERBS`. A PHI site refuses it like `snapshot`.
- Check the frames of the tab for a PHI site before a screenshot and after the capture; refuse and drop the image. Never refuse for a frame that is only not approved.
- `dropAllSites` and `dropSite` also remove `pwExtValues:` entries.
