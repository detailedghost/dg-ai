# Recipe

One JSON file for each shop. For Shop Pay see `shop-pay.md`. Every key outside this example fails `dg snipe recipe save`. `terms`, `signIn`, `drop`, `stopIf`, `review.ready` and `review.quantity` are optional.

```json
{
  "version": 1,
  "shop": "<shop>",
  "origins": ["https://shop.example.test"],
  "terms": [{ "site": "https://shop.example.test", "source": "https://shop.example.test/terms", "date": "2027-01-10", "bots": "not-allowed" }],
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

## Record

1. The human opens the item page and walks the flow once, one action at a time. The agent never acts in the page.
2. After each page, read it with `dg pw --ext snapshot`. Pick a CSS selector or a `getBy` locator for each control, never a snapshot ref. A ref ends with its snapshot.
3. Test each target with `dg pw --ext count <target>`. Keep it only when it matches 1 element.
4. Write the draft at the path that `dg stash -u snipe .json` prints. Then run `dg snipe recipe save <file>`.

## Terms

Read `robots.txt` and the terms page of each site in `origins`. Add one `terms` entry for each page that you read: the `site`, the `source` address with no part from `?` or `#`, the `date` of the read, and `bots`.

- `not-allowed`: the page says that bots, scripts or automated tools are not allowed, for all use or for a purchase.
- `no-statement`: you read the whole page and it has no such text. It never means that the site allows bots.

Do not add a page that you could not read. Each run prints the finding, or that the rules were not checked. A change of `terms` needs no new test drive.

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
