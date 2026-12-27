---
covers: ["pkg/skills-cli/src/snipe/**","plugins/dg/skills/snipe/**"]
---

[ADR 0081](../../docs/adr/0081-dg-snipe-stops-at-the-shop-pay-review-page-and-prints-a-notice-before-each-run.md)

- A recipe with `direct` stops at the Shop Pay review page. The person clicks Pay. Never add a pay click or a pay target to it.
- A direct run uses `DIRECT_VERBS` only. No verb in that list acts on an element of a page.
- Open the checkout link once in a run. Save the record `handed-off` before it when the run has `--max-total`.
- Each end message says that the order is NOT placed, except when the page shows a confirmation.
- `fetch` reads only `/cart.js` and the product file of the open shop, and only in a direct run.
- Print `useNotice` before the first request of each run and keep it in the result JSON. It never blocks a run.
- Never write or print that a site allows bots. `terms` holds `not-allowed` or `no-statement`, with the source and the day.
