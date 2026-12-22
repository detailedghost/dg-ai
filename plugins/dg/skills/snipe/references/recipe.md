# Recipe

One JSON file for each shop. Every key outside this example and the text below fails `dg snipe recipe save`. `signIn`, `drop`, `direct`, `stopIf`, `review.ready` and `review.quantity` are optional.

```json
{
  "version": 1,
  "shop": "<shop>",
  "origins": ["https://shop.example.test"],
  "signedIn": "#account-menu",
  "signIn": [
    { "name": "Email", "verb": "fill", "target": "#email", "value": "<text>" },
    { "name": "Password", "verb": "fill", "target": "#password", "credential": "pw/<site>/<name>" },
    { "name": "Sign in", "verb": "click", "target": "#sign-in" }
  ],
  "drop": { "reload": true },
  "pages": [
    { "name": "item", "steps": [{ "name": "Add to cart", "verb": "click", "target": "#add-to-cart" }] },
    { "name": "cart", "steps": [{ "name": "Checkout", "verb": "click", "target": "#checkout" }] }
  ],
  "stopIf": [{ "name": "Security code prompt", "target": "#security-code" }],
  "review": {
    "total": { "target": "#order-total", "currency": "$", "decimal": "." },
    "ready": [{ "name": "address", "target": "#ship-to" }, { "name": "payment", "target": "#payment-method" }],
    "quantity": ".qty-one",
    "buy": "#buy",
    "confirmation": "#confirmation"
  }
}
```

Verbs: `open`, `click`, `fill`, `check`. The item URL, the time and the limit are flags of each run, not recipe keys.

`"direct": "shopify-cart-link"` is for a Shopify shop only. The run reads `/products/<name>.js`. A long product description can hide the variant list there; the run then asks the public Shopify Storefront API of the shop, with no token. It opens the checkout link of one variant with quantity 1: the variant that the item address names, when it is available, or the only available one. It never takes another variant than the named one. It then sends no Add to cart click and no Checkout click. In a timed run, the first reloads come at about 0, 1.5, 3 and 5 s after the time, then each 5 s, 25 at most. With anything else it goes on with `pages`, so keep them correct. A recipe with this key never buys, except on Shop Pay as below: `--max-total` is refused, and the human pays. `"shopify-cart-link"` opens the Shop Pay checkout. `"shopify-cart-link-any-payment"` opens the plain checkout, where the human picks PayPal, Shop Pay or a card. Shopify documents no link value for PayPal. The browser asks once to let the agent see values on the shop site. The human answers that before the drop. A released dg without this key refuses the recipe, so save it under its own shop name.

## Shop Pay as the review page

Without `https://shop.app` in `origins`, dg never reads or pays on Shop Pay. With it and `"direct": "shopify-cart-link"`, the Shop Pay page is the review page, and a run with `--max-total` can click its Pay button. Add it only when the human asked dg to pay there. Such a recipe needs all of these:

- `review.ready`: the saved card and the saved address, 1 entry or more.
- `review.quantity`: a target that matches 1 element only when the quantity is 1.
- `review.item`: `{ "target": ".order-line-name", "words": ["full size"] }`. The target must match exactly 1 element, the name of the one order line. Its text must contain the `--find` text and each of `words`. dg compares letters and digits only, so `fullsize`, `full-size` and `Full Size` are equal. A word needs 3 letters or digits. A buy with no `--find` needs `words`. dg reads the first 80 characters of the name.
- `review.buy`: the Pay button in its ready state, such as `button[type=submit]:not([disabled])`.
- `review.confirmation`: it can be on Shop Pay or on the shop.

dg pays only an order that its own checkout link opened. When the run falls back to `pages`, for example with two open variants, it ends as `payment-page` and the human pays.

A selector also counts hidden copies, such as a second summary for a phone layout. Pick one copy. A buy needs a proof first: one `--stop-at-review` run of the same recipe that ends as `stop-at-review`. When each item of the shop is sold out, prove the Shop Pay page on another shop. That proof counts here for 24 hours, up to the `--at` time, when `direct` and all of `review` are equal, except `review.item.words`. `dg snipe recipe show <shop>` prints `"proof":"recipe"`, `"proof":"shop-pay"` or `null`. The shared proof says nothing about `signedIn`, `pages` or `stopIf` of this shop, so do a `--dry-run` there. In that case the run also opens the Shop Pay start page before the drop, so the human answers its site question early.

In all other recipes, do not add `https://shop.app` or `https://www.paypal.com` to `origins`. After the last checkout click or the checkout link, a tab on one of these two origins ends the run as `at-review` with `payment-page`. dg reads only the tab address there. The human checks the order and pays. Such a run gives no proof of the recipe, because dg read no total.

## Record

1. The human opens the item page and walks the flow once, one action at a time. The agent never acts in the page.
2. After each page, read it with `dg pw --ext snapshot`. Pick a CSS selector or a `getBy` locator for each control, never a snapshot ref. A ref ends with its snapshot.
3. Test each target with `dg pw --ext count <target>`. Keep it only when it matches 1 element.
4. Write the draft at the path that `dg stash -u snipe .json` prints. Then run `dg snipe recipe save <file>`.

## Rules

- The total target is the final total with tax and shipping. Its text must be the amount, because the runner reads the element label.
- The control that places the order goes only in `review.buy`, never in `pages`. A step in `pages` that places an order would buy in a `--stop-at-review` run and with no limit.
- The first target of `pages[0]` must match only the live control. The target of `pages[0]` must not match before the release. `click` refuses only a real `disabled` property, so a button that only looks off takes the one send and the run ends `stuck`.
- Check that: run `--dry-run` on the drop item before the release. The first step of `pages[0]` must be `missing` there, not `found`.
- A `credential` fill is only for the sign-in password, in `signIn`. A `credential` fill in `pages` is refused.
- The human stores the sign-in password at a terminal with `dg credentials set pw/<site>/<name>`. The recipe holds the name only. The agent never types or reads the value.
- No card, no password and no code in a `value`.
- Name, shipping address and card are saved in the shop account by the human before the drop. Use `review.ready` to check that the review page shows them. A missing one ends `at-review` with `checkout-not-ready`.
- A target inside an iframe cannot work. The run ends `stuck`.
- A step on a bot check page is refused at save.

## Repair

On `stuck`, `missing` or `ambiguous`: read the page with `snapshot`, propose one new target, test it with `count`, save with `dg snipe recipe save`, then run `--stop-at-review` again.
