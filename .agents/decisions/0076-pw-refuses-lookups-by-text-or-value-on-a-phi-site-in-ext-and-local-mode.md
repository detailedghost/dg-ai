---
covers: ["pkg/common/src/phi-target.ts","pkg/extension/lib/background/pw-ext.ts","pkg/extension/lib/features/pw-ext-page.ts","pkg/extension/lib/background/pw-verbs/*.ts","pkg/skills-cli/src/pw/core/dispatch.ts","pkg/skills-cli/src/pw/core/phi.ts","pkg/skills-cli/src/pw/core/tabs.ts","pkg/skills-cli/src/pw/daemon.ts"]
---

[ADR 0076](../../docs/adr/0076-pw-refuses-lookups-by-text-or-value-on-a-phi-site-in-ext-and-local-mode.md)

- Decide the target of every verb on a PHI page with `isPhiSafeTarget` and `phiLookupRefusal` in `pkg/common/src/phi-target.ts`. Add no second check.
- In ext mode call it where `hiddenBefore` is taken (`run`, `moduleVerb`), so the check and the hide flag share one answer. In local mode call it in `dispatch` through `lookupRefusal`, from the `targets` and `looksUpValue` of the verb spec.
- Local mode decides if a page is PHI in `phiOrigin` (`pkg/skills-cli/src/pw/core/phi.ts`). A future allowance goes there and in the PHI decision of the extension, nowhere else.
- A local verb that writes page content to a file calls `assertUnlisted` after the read and before the write.
- A new verb that names an element must list its target positionals in `targets`; a test fails when it does not.
- Keep every refusal text free of anything that depends on the page.
- Ext mode decides PHI in `phiDecision` (`pw-ext.ts`), with the question read, record, lookup or hide. Add an allowance there, per question and per frame, not in a caller.
- Test an address with `phiPageAddress` (`pkg/common/src/phi-sites.ts`), so `blob:`, `filesystem:` and `view-source:` count by their site.
- A write to `config.toml` must pass `phiSitesDropped` (Bun) or `SiteKey.Covers` (C#); a verb never removes or narrows a listed site.
