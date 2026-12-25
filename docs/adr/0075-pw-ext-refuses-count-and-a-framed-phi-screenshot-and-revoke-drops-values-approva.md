# pw --ext refuses count and a framed PHI screenshot, and Revoke drops values approvals

Status: Accepted
Date: 2026-12-24
Topic: Skills

Related: this record replaces consequence L11 of [ADR 0074](0074-dg-snipe-runs-a-saved-shop-recipe-in-the-real-browser-and-buys-once-under-a-limi.md) ("`count` is not a page data verb"). It builds on [ADR 0035](0035-pw-ext-real-browser.md) and [ADR 0065](0065-site-and-web-mcp-prompts-offer-scope-and-remember-and-the-person-can-revoke.md).

## Context

- A site with the PHI flag, or in `pw.phi_sites`, refuses the page data verbs.
- `count` was not one of them. It returns up to 20 element names of 80 characters each, which is page text. A name locator can also answer yes or no about the text of a page.
- `screenshot` checked only the address of the tab. A visible frame of a PHI site was in the picture, while `snapshot` refuses that frame.
- Revoke and Revoke all removed the allowed sites but left the values approval (`pwExtValues:`), so `network --values` and `storage --values` kept working on a revoked site.
- A title can hold a patient name. `current`, `tabs`, the `### Page` line that ends most replies, a dialog read, and the element names in the replies of `click`, `fill`, `press`, `upload`, `pick`, `check`, `uncheck`, `type`, `keydown` and `keyup` still returned that text.

## Decision

- `count` is a page data verb. A PHI site refuses it with the same text as `snapshot`.
- Before a screenshot, and again after the capture, the extension lists the frames of the tab. When one frame is on a PHI site, the screenshot is refused and the image is dropped. The text names the site and says a frame shows it. A frame that is only not approved does not refuse the screenshot.
- On a PHI site the reply keeps the tab number and the origin, and hides the rest. The `### Page` line shows the origin and `(hidden: PHI site)` in place of the title. `tabs` lists `(hidden: PHI site)` in place of each title. A dialog read shows the type and the outcome, not the message or the default value. The page scripts of `click`, `fill`, `press`, `upload`, `pick`, `check`, `uncheck`, `type`, `keydown` and `keyup` get the fixed text and name an element by role only, such as `button (name hidden: PHI site)`. They list no option names.
- One check decides it for each reply: the config list, then the session flag. It runs at reply time, so a site flagged after the tab opened, and a tab that redirected onto a PHI site, are hidden too. A check that cannot be made hides the page. The person's own screens, the site popup and the approval question, keep the title.
- `dropAllSites` removes every values approval. `dropSite` removes the values approval of that site, with the same group key test as the site list.

## Consequences

- A `dg snipe` run on a PHI site is refused at its `selection` gate, so it never needed `count` there. A recipe that polls `count` on a PHI site now gets the PHI refusal, which the driver maps to the `phi-site` outcome. On a site the person flagged in the popup, `current` now answers with the origin and the hidden title, so the run stops with `phi-site` at its first `current` reply instead of waiting for the page address to change.
- The person who revokes a site must approve the values popup again on the next `--values` call.
- The check and the capture are two steps. The second check makes the gap short but not zero.
- A `getByText` or `getByLabel` target still answers yes or no about page text, and a refusal of the click says which. Refs come from `snapshot`, which a PHI site refuses, so an agent there acts with CSS selectors. Whether to refuse name locators on a PHI site is open.
- `pick` no longer lists the options of a PHI page when none matches.
- Trusted input is refused on a PHI page, so it never names the element under a point there.
- Local mode is not changed here. `tab-new`, `tab-select` and `tab-close` list every tab with its title and address, and driver errors can quote element text, on a `pw.phi_sites` site.
- `dg proto --ext` opens an address the agent gives and is not gated by the PHI check. It is not changed here.

## Diagram

```mermaid
flowchart LR
  A[screenshot request] --> B{frame on a PHI site?}
  B -- yes --> R[refuse, no capture]
  B -- no --> C[capture]
  C --> D{frame on a PHI site now?}
  D -- yes --> X[drop the image, refuse]
  D -- no --> O[return the image]
```

## Other options

- Return only the number from `count`. It still lets a name locator answer questions about page text, so we refuse the verb.
- Refuse a screenshot for every frame that is not approved. That is a product decision, so only a PHI frame refuses for now.
