# Shop Pay

A recipe with `direct` is for a Shopify shop. dg opens the checkout link of one exact variant, checks the order on Shop Pay and stops there. The order is NOT placed. The person clicks Pay. dg cannot click a pay button in such a run, and the recipe has no key for one.

```json
{
  "version": 1,
  "shop": "<shop>",
  "origins": ["https://shop.example.test"],
  "direct": "shopify-cart-link",
  "terms": [{ "site": "https://shop.example.test", "source": "https://shop.example.test/robots.txt", "date": "2027-01-10", "bots": "no-statement" }],
  "stopIf": [{ "name": "Security code prompt", "target": "#security-code" }],
  "review": {
    "item": { "target": "<line of the order>", "text": "<name> <size>" },
    "quantity": "<target with the quantity, such as 1 or Quantity: 1>",
    "ready": [{ "name": "address", "target": "<saved address>" }, { "name": "card", "target": "<saved card>" }],
    "total": { "target": "<order total>", "currency": "$", "decimal": "." },
    "confirmation": "<text of the thank-you page>"
  }
}
```

Only `stopIf` and `terms` are optional. `origins` has exactly one site. For `terms` see `recipe.md`; here it can also name the site `https://shop.app`.

## Record

1. The person signs in to Shop Pay in the browser and saves an address and a card there.
2. The person opens `https://<shop>/products/<name>?variant=<id>`, with the item in stock, and goes to Shop Pay once. The agent reads that page with `dg pw --ext snapshot` and picks each target there.
3. `review.ready` needs the entries `address` and `card`. `review.item.target` must match each line of the order, so that a second line stops the run. The text of `review.quantity` must be `1`, alone or as in `Quantity: 1`, `Qty 1`, `x1`, `1 ×` and `1 item`. With another word there, pick a target with only the number.
4. `text` is the whole text of that line: the name, then the size or color, in the order of the page. Case, spaces, hyphens and separators count only between digits. Pick a target with no price and no quantity in it. Shop Pay does not show the variant number, so this text is the check of the size.
5. Test each target with `dg pw --ext count <target>`. It must match one element with a text of at most 80 characters. dg also counts hidden elements, so pick a visible one. `getByRole` skips hidden ones, but only `ready` and `confirmation` can have a `getBy` target.
6. The targets of item, quantity and total are CSS selectors. The element can have no `aria-label`, `aria-labelledby`, `alt`, `title`, `placeholder` or `<label>`, and in it no field and no `id`, `name` or `autocomplete`. dg cannot trust such a text and stops.

## A run

`--item` needs `/products/<name>?variant=<id>` with one variant. A name that the browser masks is refused. `--find` is refused. First run `--stop-at-review` on an item in stock. Another `text` keeps the proof. Each other change of a target needs a new test drive.

1. dg opens each page in a new tab. First it opens the item page. The cart must be empty. Then it opens the start page of Shop Pay, so the site question comes early. The browser asks one time for values, because dg reads `/cart.js` and the product file.
2. At the time it waits until the variant is available, for at most 120 s, and opens the link once. When the product file is too long to read, it opens the link at the time.
3. On Shop Pay it checks the item, the quantity, the address, the card and the total, until two reads show the same and each check holds, or the reads end. Then it compares the total with `--max-total`.
4. It ends as `pay-by-hand`. Tell the person at once: the order is NOT placed, the total, and that they must go to the newest tab of the group, check the item and the total there and then click Pay. dg does not know if a text is covered.

Each other end after the link says that dg does not know if the order is placed, because the person can pay at any time. They must check their orders first.

With `--max-total`, dg saves an order record `handed-off` before it opens the link, because the person can pay in that page. Each later run for the product, or for the variant under another name, then needs `--allow-repeat`, also a test drive. A test drive and a run with no `--max-total` save no record, but the page that they leave open can be paid. Say that.

The result has two more keys. `message` is the text for the person. `checkout` has `item`, `quantity` and `variant`, or is `null`.

## Reasons

- `pay-by-hand`: each check holds and the total is at or under the limit. The person clicks Pay.
- `payment-page`: the link did not reach Shop Pay. The person finishes in the open tab.
- `item-not-confirmed`: the order line is not the `text` of the item.
- `cart-not-empty`, `cart-not-known`: empty the cart. dg never does.
- `variant-not-listed`, `not-available`: the product does not have the variant, or it is sold out.
- `product-not-known`: the shop did not give a product file that dg can read.
- `no-tab`: a tab that the run reads was closed.
