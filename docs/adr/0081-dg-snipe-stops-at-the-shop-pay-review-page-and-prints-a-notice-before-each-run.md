# dg snipe stops at the Shop Pay review page and prints a notice before each run

Status: Accepted
Date: 2026-12-27
Topic: Skills

Related: [ADR 0074](0074-dg-snipe-runs-a-saved-shop-recipe-in-the-real-browser-and-buys-once-under-a-limi.md). This record adds a second kind of recipe, its verb list and the notice. Each rule of ADR 0074 for a click recipe stays.

## Context

- A Shopify shop has a checkout link for one exact variant, and Shop Pay shows the whole order before the payment.
- A click on Pay by dg is safe only when the browser compares the order in the same step as the click. That guard is large, and its review did not come to an end.
- The slow part of a drop is the way to the payment page. The last click is fast for a person who sits at the browser.
- A site can forbid bots or automated tools in its terms. The person must know that before a run.

## Decision

**Stop at the review page**

- A recipe with `direct` opens the link of the variant that `--item` names, one time in a run, and checks the order on Shop Pay: item, quantity 1, saved address, saved card and total. It then stops. The person clicks Pay.
- A direct run gets a driver with six verbs: `new`, `tabs`, `current`, `selection`, `count` and `fetch`. None of them acts on an element, and the driver refuses each other verb. The recipe has no key for a pay button. So no path of the run can click one.
- The run opens each page in a new tab and never sends a tab to another address. The person can use a tab of the run at any moment, so no check before a navigation can keep the page of the person safe.
- `fetch` names the full address of the shop, so the browser refuses it on a page of another site. It reads only the cart and the product file, with the language and country part of the item address, such as `/en-us`. The checkout link has the same part. A click recipe still never sends it.
- The total counts when two reads after each other show the same order at one address and no confirmation shows after them. A total over `--max-total`, another item and a total that dg cannot read each have their own reason. The end message says that the order is NOT placed on `pay-by-hand` and when the link did not open. After the link opened, each other message says that dg does not know if the order is placed, because the person can pay while dg reads.
- The item, the quantity and the total come from the text of an element. An element that has a name from an attribute or a `<label>` counts as not readable, because that name can differ from the text.
- A challenge page that any read of the run saw stops the run, also when the tab goes on after it.
- A run with `--max-total` saves the order record `handed-off` before it opens the link, because the person can pay in that page. It blocks each later direct run for the product until `--allow-repeat`, also a test drive, because that opens a checkout too. A test drive and a run with no limit save no record.
- The test drive rule of ADR 0074 (HL-4) also holds here, although dg does not buy. The text of the item is not part of the proof.

**Notice**

- Each run prints a notice before the first request, also a dry run and a timed run: the use is on the responsibility of the person, and dg is not liable. The result JSON holds the same lines in `useNotice`.
- The agent that records a recipe reads `robots.txt` and the terms page, and stores each finding in `terms` with the site, the source address and the day. The run prints the finding for each site, or that the rules were not checked.
- A finding is `not-allowed` or `no-statement`. No value says that a site allows bots.
- The notice informs and stops nothing. `terms` is not part of the proof.

## Consequences

- The person must be at the browser to pay. A drop can sell out before the click.
- dg reads the text of an element, not if a person can see it. The message says to check the page, and that page decides.
- dg does not see if the person paid. It keeps the record and does not wait for a confirmation.
- A run leaves two tabs for each preparation and one for the checkout open in the tab group. The checkout tab is not brought to the front.
- A stored finding can be old. The notice shows its day.
- A shop that keeps its own checkout page ends as `payment-page`.

## Diagram

```mermaid
flowchart TD
    N["print the notice"] --> I["item page: address, cart, stock"]
    I --> S["start page of Shop Pay in its own tab"]
    S -->|"each check on the item page holds"| O["save the record handed-off"]
    O --> L["open the checkout link once in a new tab"]
    L -->|"shop keeps the checkout"| H["payment-page: the person finishes"]
    L -->|"Shop Pay"| R["read the order until two reads are the same"]
    R -->|"a check fails"| A["stop with its reason: dg does not know if the order is placed"]
    R -->|"each check holds"| P["pay-by-hand: NOT placed, the person clicks Pay"]
```

## Other options

- **A click on Pay by dg.** It needs a guarded click in the extension and the daemon. It can come later as its own change.
- **Read the terms in each run.** It adds requests before a drop, and a program cannot judge a legal text. The recording agent reads it once.
- **Block a run when a site forbids bots.** The person decides. The notice gives the fact and the source.
