---
covers: ["pkg/skills-cli/src/snipe/**","plugins/dg/skills/snipe/**"]
---

[ADR 0081](../../docs/adr/0081-dg-snipe-stops-at-the-shop-pay-review-page-and-prints-a-notice-before-each-run.md)

- A recipe with `direct` stops at the Shop Pay review page. The person clicks Pay. Never add a pay click or a pay target to it.
- A direct run uses `DIRECT_VERBS` only. No verb in that list acts on an element of a page or replaces the page of a tab. Never add `open` to it: each page gets a new tab.
- Open the checkout link once in a run. Save the record `handed-off` before it when the run has `--max-total`.
- An end message says that the order is NOT placed only on `pay-by-hand` and when the checkout link did not open. After the link opened, each other message says that dg does not know it, because the person can pay at any moment.
- `fetch` reads only `/cart.js` and the product file of the shop, by full address with the language and country part of the item address, and only in a direct run.
- Print `useNotice` before the first request of each run and keep it in the result JSON. It never blocks a run.
- Never write or print that a site allows bots. `terms` holds `not-allowed` or `no-statement`, with the source and the day.
