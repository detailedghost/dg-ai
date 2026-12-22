# Run

`dg snipe run` prints one JSON object on stdout. Progress lines go to stderr with the prefix `snipe:`.

## Flags to the CLI

| Skill input | CLI |
|---|---|
| shop name | `dg snipe run <shop>` |
| item URL | `--item <url>`, plus `--ext` always |
| time | `--at <time>`, with an offset or `Z` |
| human limit | `--max-total <amount>`, only from the human |
| test drive | `--dry-run` or `--stop-at-review`, not both |
| list page | `--item <list-url> --find <name>` |
| one more order | `--allow-repeat`, only when the human asked |

A run with no test flag is a buy run. It buys only with `--max-total`, a proven recipe (for Shop Pay, also through an equal review proven on another shop within 24 hours), a readable total at or under the limit and no order record. A timed run needs `plugins.snipe.settings.alert_to`, or a desktop notice that works.

## Result

Keys: `run`, `shop`, `item`, `mode`, `status`, `reason`, `page`, `step`, `steps`, `total`, `maxTotal`, `at`, `startsIn`, `leadOk`, `startedAt`, `firedAt`, `endedAt`, `alert`, `notice`. A key with no value is `null`.

| Status | Reasons | Exit |
|---|---|---|
| `dry-run-passed` | none | 0 |
| `dry-run-failed` | `missing-target`, `sign-in-needed`, or a stop reason | 3 |
| `at-review` | `stop-at-review`, `no-max-total`, `over-max-total`, `total-unreadable`, `total-changed`, `page-changed`, `checkout-not-ready`, `quantity-not-one`, `item-not-confirmed`, `payment-page` | 0 |
| `bought` | none | 0 |
| `unknown` | `buy-reply-lost`, `no-confirmation`, `challenge-after-buy` | 4 |
| `stopped` | `challenge`, `blocked`, `off-site`, `origin-changed`, `stuck`, `buy-target`, `page-changed`, `not-released`, `sign-in-needed`, `site-not-allowed`, `phi-site`, `stopped-by-human`, `no-session`, `browser-timeout`, `browser-error`, `already-ordered`, `buy-not-ready`, `alert-failed`, `state-error`, `unmask-not-ended` | 3 |

A refusal before any request prints one error line and exits 1. A held run lock exits 2.

## Reasons

- `challenge`: a bot check page. Never answer it.
- `blocked`: a `stopIf` element showed.
- `off-site`, `origin-changed`: the page left the `origins` of the recipe.
- `stuck`: a target did not match 1 element within 15 s, or the item page did not open.
- `buy-target`: a click step hits the buy control, or dg cannot compare the two. Remove the step, or use CSS selectors for it and for `review.buy`.
- `total-changed`: the total changed just before the buy click. No click happened.
- `page-changed`: the item page or the review page changed to another page. No click happened there.
- `not-released`: the first target did not show within 120 s after the time.
- `sign-in-needed`: signed out, and the sign-in did not work.
- `site-not-allowed`, `phi-site`, `stopped-by-human`, `no-session`, `browser-timeout`, `browser-error`: the browser side ended the run.
- `already-ordered`: the confirmation shows already, or an order record exists for a found item.
- `buy-not-ready`: the buy control was not ready. No click happened. The order record is `not-sent`.
- `alert-failed`, `state-error`, `unmask-not-ended`: dg could not alert, write its state or end a grant.
- `checkout-not-ready`, `quantity-not-one`: a `review.ready` target or the quantity target is missing. `step` names it. The step `sign-in or code` is a password or code field on Shop Pay: only the human answers it.
- `item-not-confirmed`: the order does not show exactly one line with the `--find` text and each word of `review.item`. No click happened. The human checks the page and decides.
- `over-max-total`, `total-unreadable`, `no-max-total`, `stop-at-review`: stopped on the review page by design.
- `payment-page`: the checkout is open on Shop Pay, PayPal or, with the plain checkout link, on the shop. dg did not pay there. Tell the human to check the item, the quantity and the total, and to pay by hand. Start no new run.
- `buy-reply-lost`, `no-confirmation`, `challenge-after-buy`: the buy click was sent. Tell the human to check the orders in the shop.

## Alerts

One alert goes on two channels at once: a phone text to `plugins.snipe.settings.alert_to`, and a desktop notice with the title `dg snipe`. The result key `alert` is the phone result and `notice` is the desktop result. Each is `sent`, `failed` or `off`. With `alert_to` set, only the phone result can stop a timed run, before the wait. With no `alert_to`, the desktop result does. A dry run sends no alert.

- Armed: `snipe <shop>: armed for <time>`
- Bought: `snipe <shop>: bought, total <total>`
- Unknown: `snipe <shop>: the buy click was sent and no confirmation was seen. Check your orders in the shop. Do not run again before you check.`
- Payment page: `snipe <shop>: at-review (payment-page) The checkout is open in your browser. Check the item, the quantity and the total, then pay by hand. Do not run again.`
- Other: `snipe <shop>: <status> (<reason>)`, then the total, then `Check: <step>.` for `checkout-not-ready`, `quantity-not-one` and `item-not-confirmed`.

## Browser questions

The first request on a new site opens a question in the browser. No answer within 60 s is a refusal. A password fill from the credential store opens one more question for the page. The human answers. The agent never does.
