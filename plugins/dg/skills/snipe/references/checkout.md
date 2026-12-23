# Checkout and alerts

## Shop Pay as the review page

Without `https://shop.app` in `origins`, dg never reads or pays on Shop Pay. With it and `"direct": "shopify-cart-link"`, the Shop Pay page is the review page, and a run with `--max-total` can click its Pay button. Add it only when the human asked dg to pay there. Such a recipe needs all of these:

- `review.ready`: the saved card and the saved address, 1 entry or more.
- `review.quantity`: a target that matches 1 element only when the quantity is 1.
- `review.item`: `{ "target": ".order-line-name", "words": ["full size"] }`. The target must match exactly 1 element, the name of the one order line. Its text must contain the `--find` text and each of `words`. dg compares letters and digits only, so `fullsize`, `full-size` and `Full Size` are equal. A word needs 3 letters or digits. A buy with no `--find` needs `words`. dg reads the first 80 characters of the name.
- `review.buy`: the Pay button in its ready state, such as `button[type=submit]:not([disabled])`.
- `review.confirmation`: it can be on Shop Pay or on the shop.

dg pays only an order that its own checkout link opened. When the run falls back to `pages`, for example with two open variants, it ends as `payment-page` and the human pays.

A selector also counts hidden copies, such as a second summary for a phone layout. Pick one copy. A buy needs a test drive on this shop in the last 7 days, up to the `--at` time, with any item in stock. It saves the checkout type and the payment methods; `recipe show` prints them as `checkout`, one entry for each `origin`. `proven` is true only when each shop in `origins` has an entry of type `shop-pay`; a buy needs only the entry of the shop of its item. The test drive must use the checkout link: for an item with several variants, give the address with `?variant=<id>`. The review also needs a proof: one `--stop-at-review` run of the same recipe that ends as `stop-at-review`. When each item of the shop is sold out, prove the Shop Pay page on another shop. That proof of the review counts here for 24 hours, up to the `--at` time, when `direct` and all of `review` are equal, except `review.item.words`. `dg snipe recipe show <shop>` prints `"proof":"recipe"`, `"proof":"shop-pay"` or `null`. The shared proof says nothing about `signedIn`, `pages` or `stopIf` of this shop, so do a `--dry-run` there. In that case the run also opens the Shop Pay start page before the drop, so the human answers its site question early.

In all other recipes, do not add `https://shop.app` or `https://www.paypal.com` to `origins`. After the last checkout click or the checkout link, a tab on one of these two origins ends the run as `at-review` with `payment-page`. dg reads only the tab address there. The human checks the order and pays. Such a run gives no proof of the recipe, because dg read no total.

## A checkout that stays on the shop

Some shops keep their own checkout page and never go to Shop Pay. dg reads that page and never pays there: the run ends as `payment-page` and the human pays. Name the parts of the page in `checkout`:

```json
"checkout": {
  "total": { "target": "#order-total", "currency": "$", "decimal": "." },
  "item": { "target": ".order-line-name", "words": ["full size"] },
  "quantity": ".order-line-count",
  "pending": ["getByText('Enter shipping address')"]
}
```

`pending` has 1 to 4 targets that show while the shipping or the tax is not in the total. A total is final only when none of them shows and the amount stays the same for 1.5 s. The quantity target is the element with the number, or an element that exists only for a quantity of 1.

With no `direct`, a test drive that ends there is no proof. A buy is refused: leave out `--max-total` and pay by hand.

The result key `checkout` has the page type, the item, the quantity, the total, `totalFinal`, the methods and the first `fault`. A method in `notKnown` can still be there: it can load late or be in a frame.

## Alerts

One alert goes on two channels at once: a phone text to `plugins.snipe.settings.alert_to`, and a desktop notice with the title `dg snipe`. The result key `alert` is the phone result and `notice` is the desktop result. Each is `sent`, `failed` or `off`. With `alert_to` set, only the phone result can stop a timed run, before the wait. With no `alert_to`, the desktop result does. A dry run sends no alert.

- Armed: `snipe <shop>: armed for <time>`
- Bought: `snipe <shop>: bought, total <total>`
- Unknown: `snipe <shop>: the buy click was sent and no confirmation was seen. Check your orders in the shop. Do not run again before you check.`
- Payment page: `snipe <shop>: at-review (payment-page) The checkout is open in your browser. Check the item, the quantity and the total, then pay by hand. Do not run again.`
- Other: `snipe <shop>: <status> (<reason>)`, then the total, then `Check: <step>.` for `checkout-not-ready`, `quantity-not-one` and `item-not-confirmed`.
