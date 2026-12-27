# Shop Pay

A recipe with `direct` is for a Shopify shop. dg opens the checkout link of one exact variant, checks the order on Shop Pay and stops there. The order is NOT placed. The person clicks Pay. dg has no way to click a pay button in such a run, and the recipe has no key for one.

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
3. `review.ready` needs the entries `address` and `card`. `review.item.target` must match each line of the order, so that a second line stops the run. The text of `review.quantity` must be `1`, alone or as in `Quantity: 1`, `Qty 1`, `x1`, `1 ×` and `1 item`. With another word there, pick a target that has only the number.
4. `text` is the whole text of that line: the name, then the size or color, in the order of the page. Case, spaces, hyphens and separators do not count, except between digits. Pick a target with no price and no quantity in it. Shop Pay does not show the variant number, so this text is the check of the size.
5. Test each target with `dg pw --ext count <target>`. It must match exactly one element with a text of at most 80 characters. dg also counts hidden elements, so pick a target that a person can see. `getByRole` skips hidden ones, but only `ready` and `confirmation` can have a `getBy` target.
6. The targets of the item, the quantity and the total are CSS selectors. dg reads the text of the element there, so the element can have no `aria-label`, `aria-labelledby`, `alt`, `title` or `placeholder`, and no `<label>` for it or around it. Such a name can differ from the text, and the run then stops. Pick the element inside it that has only the text.

## A run

`--item` needs `/products/<name>?variant=<id>` with one variant. `--find` is refused. First run `--stop-at-review` on an item in stock. Another `text` keeps the proof. Each other change of a target needs a new test drive.

1. dg opens the item page. The cart must be empty. Then it opens the start page of Shop Pay, so that the site question comes early. The browser asks one time for values, because dg reads `/cart.js` and the product file.
2. At the time it waits until the variant is available, for at most 120 s, and opens the link once. When the product file is too long to read, it opens the link at the time.
3. On Shop Pay it checks the item, the quantity, the address, the card and the total, until two reads show the same and each check holds, or until the reads end after some seconds. Then it compares the total with `--max-total`.
4. It ends as `pay-by-hand`. Tell the person at once: the order is NOT placed, the total, and that they must check the item and the total on the page and then click Pay. dg does not know if a text on the page is covered.

After the link opened, each other end says that dg does not know if the order is placed, because the person can pay while dg reads the page. Tell them to check their orders first.

With `--max-total`, dg saves an order record `handed-off` before it opens the link, because the person can pay in that page. Each later run for the product, or for the same variant under another product name, then needs `--allow-repeat`, also a test drive. A test drive and a run with no `--max-total` save no record, but the page that they leave open can be paid. Tell the person that.

The result has two more keys. `message` is the text for the person. `checkout` has `item`, `quantity` and `variant`, or is `null`.

## Reasons

- `pay-by-hand`: each check holds and the total is at or under the limit. The person clicks Pay.
- `payment-page`: the link did not reach Shop Pay. The person finishes in the open tab.
- `item-not-confirmed`: the order line is not the `text` of the item.
- `cart-not-empty`, `cart-not-known`: empty the cart. dg never does.
- `variant-not-listed`, `not-available`: the product does not have the variant, or it is sold out.
- `product-not-known`: the shop did not give a product file that dg can read.
- `no-tab`: the tab of the run was closed.
