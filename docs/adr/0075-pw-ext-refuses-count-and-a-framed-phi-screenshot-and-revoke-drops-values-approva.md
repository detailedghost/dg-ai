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

## Decision

- `count` is a page data verb. A PHI site refuses it with the same text as `snapshot`.
- Before a screenshot, and again after the capture, the extension lists the frames of the tab. When one frame is on a PHI site, the screenshot is refused and the image is dropped. The text names the site and says a frame shows it. A frame that is only not approved does not refuse the screenshot.
- `dropAllSites` removes every values approval. `dropSite` removes the values approval of that site, with the same group key test as the site list.

## Consequences

- A `dg snipe` run on a PHI site is refused at its `selection` gate, so it never needed `count` there. A recipe that polls `count` on a PHI site now gets the PHI refusal, which the driver maps to the `phi-site` outcome.
- The person who revokes a site must approve the values popup again on the next `--values` call.
- The check and the capture are two steps. The second check makes the gap short but not zero.
- Open: `current`, `tabs`, a dialog read and the reply of `click`, `fill` and `select` still return a title, an address or an element name on a PHI site. They stay as they are until the person decides.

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
