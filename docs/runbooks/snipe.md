---
title: Snipe timed drop purchase
purpose: Record a shop recipe, test drive it, and run it at a timed drop with /dg:snipe and dg snipe.
owner: dg maintainers
last_verified: 2026-12-27
tags:
  - team:dg
  - component:snipe
  - type:cli
---

# Snipe timed drop purchase

- [What it does and who uses it](#what-it-does-and-who-uses-it)
- [Config and secrets](#config-and-secrets)
- [Deploy](#deploy)
- [Verify](#verify)
- [Operate](#operate)
- [Notice](#notice)
- [Refusals](#refusals)
- [Stop reasons](#stop-reasons)
- [After unknown](#after-unknown)
- [Roll back](#roll-back)
- [FAQ](#faq)
- [Owners](#owners)

## What it does and who uses it

`dg snipe` runs a saved recipe of one shop in your real browser. The run makes no AI call. An agent records the recipe and repairs it, and never acts at the drop moment. A run buys at most once, only under `--max-total`, and only for a recipe that a test drive proved. It never answers a bot check. A recipe with `direct` never buys: it stops at the Shop Pay review page and you click Pay. The first use of a recipe is a test drive.

Anyone who buys at a timed drop and has the dg extension paired uses it. For the full check of a new build on the drop machine, see [Snipe final check](snipe-final-check.md).

## Config and secrets

| Name | Kind | Lives in | Controls |
|---|---|---|---|
| `plugins.snipe.settings.alert_to` | Setting | dg config | The phone target of your own, such as `+<handle>`. Optional: with no value, a timed run uses the desktop notice alone. |
| `pw/<site>/<name>` | Credential | dg credential store | The sign-in password of a shop, only when the recipe signs in. |
| Recipes | Files | `<data>/snipe/recipes/<shop>.json` | One recipe for each shop. Never commit one. |
| State | File | `<state>/snipe/state.json` | The proof of each recipe and the order records. |

A recipe holds no password, no card and no code. The human saves the name, the shipping address and the card in the shop account. Run `dg credentials set pw/<site>/<name>` only for a sign-in password, at a terminal.

## Deploy

1. [ ] Install the dg plugin and CLI, and pair the extension. See [Install](../install.md).
2. [ ] Optional: set the phone target. Without it, alerts show only on the desktop: `dg config set plugins.snipe.settings.alert_to +<handle>`.
3. [ ] Install a desktop notice tool: `notify-send` on Linux, `osascript` on macOS, `powershell.exe` on WSL and Windows. With none, a run sends only the phone alert.
4. [ ] Run `dg doctor snipe`. It proposes the allow rule `Bash(dg snipe:*)`. It proposes separate rules for `dg bg run`, `dg pw` and `dg credentials`.
5. [ ] In the shop account, save the name, the shipping address and the card.
6. [ ] Store the sign-in password, when the recipe signs in: `dg credentials set pw/<site>/<name>`.

## Verify

1. Run `dg doctor snipe`. Expect the skill files, the extension checks, `tool-notice` and `allow-rule`. A missing notice tool is a warning.
2. Run `dg snipe recipe show`. Expect each saved recipe with `proven` as `true` or `false`.

## Operate

### Record

1. Run `/dg:snipe record <shop>`. The human does each action in the page. The agent reads the page and writes the draft.
2. Run `dg snipe recipe save <file>`. It prints `shop`, `hash`, `pages`, `steps` and `proven`.

### Test drive

1. Run `dg snipe run <shop> --item <url> --ext --dry-run`. Expect `dry-run-passed`.
2. Run `dg snipe run <shop> --item <url> --ext --stop-at-review` on a normal item. Expect `at-review` with the reason `stop-at-review`.
3. Compare the printed `total` with the order total on the review page. If they differ, repair the total target.
4. Empty the cart.

### Run

```sh
dg snipe run <shop> --item <url> --ext --at <time> --max-total <amount>
```

A timed run starts with `dg bg run`. The run prepares 120 s before the time and watches for 120 s. Without `--max-total` it stops on the review page.

### Shop Pay: you click Pay

Use a `direct` recipe and the address of one variant. See `plugins/dg/skills/snipe/references/shop-pay.md` for the recipe:

```sh
dg snipe run <shop> --item "https://<shop>/products/<name>?variant=<id>" --ext --at <time> --max-total <amount>
```

1. Before the first run, sign in to Shop Pay, save an address and a card there, and empty the cart of the shop.
2. The run opens each page in a new tab of its tab group, so it never replaces a page of yours. It opens the checkout link once, checks the item, the quantity, the address, the card and the total, and ends as `pay-by-hand`.
3. Read the message: `snipe <shop>: the order is NOT placed. Total <total>. Check the item and the total on the page in your browser, then click Pay yourself.`
4. Go to the newest tab of the tab group. dg does not bring it to the front. Check the item and the total on the page. Then click Pay, or close the page.

dg reads the text of the page. It does not see that a text is hidden or covered. The page can also change after the check. So the page that you see decides, not the message.

With `--max-total`, dg saves an order record `handed-off` before it opens the link. Each later run for that product, or for the same variant under another product name, needs `--allow-repeat`, also a test drive. A dry run does not. Check your orders first. A test drive and a run with no `--max-total` save no record, but the checkout page that they leave open can be paid. Their message says so. Close that page when you do not want the item.

## Notice

Each run, also a dry run and a timed run, first prints lines that start with `snipe: notice:` on stderr. The result JSON has the same lines in `useNotice`, so a run under `dg bg run` keeps them in its log.

- The use of `dg snipe` is at your own discretion and on your own responsibility. dg is not liable, for example when a run breaks the terms of service of a site.
- For each site of the recipe: the page that states that bots or automated tools are not allowed, with the day of the read. Or the pages that were read and have no such statement. Or that the rules were not checked.

The notice comes from the `terms` entries of the recipe, which the recording agent writes. The run does not read the terms itself, and the finding can be old. The notice stops nothing. No statement does not mean that the site allows bots.

## Refusals

A refusal prints one error line and exits 1. The run sent no request. A held run lock exits 2.

| Message | Fix |
|---|---|
| `dg snipe run drives your real browser. Pass --ext.` | Add `--ext`. |
| `Use --dry-run or --stop-at-review, not both.` | Pick one. |
| `--item is required.` | Pass `--item <url>`. |
| `--item is not on a site of the <shop> recipe.` | Use a URL on an origin of the recipe. |
| `No recipe is saved for <shop>.` | Run `dg snipe recipe show` and save the recipe. |
| `<shop> is not a shop name. A shop name has lowercase letters, digits and hyphens.` | Use the name of a saved recipe. |
| `--at needs a time with an offset, such as 2027-01-15T18:00:00-05:00.` | Add an offset or `Z`. |
| `--at is in the past.` | Give a later time. |
| `--at is more than 23 hours away. Start the run later.` | Start the run within 23 hours of the time. |
| `--max-total needs a plain amount such as 250 or 249.99.` | Give digits and an optional decimal part. |
| `--find takes 2 to 80 letters, digits, spaces, dots, apostrophes or hyphens.` | Shorten or simplify the name. |
| `plugins.snipe.settings.alert_to must be a phone target such as +<handle>.` | Fix the value. |
| `The <shop> recipe is not proven. Run dg snipe run <shop> --item <url> --ext --stop-at-review on a normal item first.` | Test drive the saved recipe. A change to the recipe needs a new test drive. |
| `An order record exists for this item (<state>, <date>). Check your orders in the shop. Pass --allow-repeat only when you want one more.` | Check the orders in the shop first. |
| `<origin> is in pw.phi_sites. dg snipe does not run on a PHI site.` | None. Use another shop. |
| `A recipe with direct needs an --item such as https://<shop>/products/<name>?variant=<id>, with one variant.` | Choose the size or color on the product page and copy the address. |
| `The browser hides a part of this --item address, because it looks like a secret. dg cannot check the page. Buy this item by hand.` | None. The mask reads some product names, such as one that starts with `sk` and has ten or more letters, as a key. |
| `has a part that the browser hides or cuts. dg cannot check it.` | The message follows `recipe.review.item.text`. Copy the text as the page shows it. The browser cuts a text after 80 characters, so pick a target with a shorter one. When the mask still hides a word, buy the item by hand. |
| `has the name <name> two times, or dg uses it for another check` | The message follows `recipe.review.ready`. Pick another name. `item`, `quantity` and `sign-in or code` belong to dg. |
| `A recipe with direct takes no --find. Give the address of the product with ?variant=<id>.` | Leave out `--find`. |
| `Another dg snipe run is active.` | Wait for the other run, or find the process. |
| `Cannot read the recipe file.` | Check the path. |
| `The recipe file is not JSON.` | Fix the JSON. |
| `The saved recipe for <shop> is not JSON. Save it again.` | Run `dg snipe recipe save <file>`. |
| `The snipe state file is not JSON. Fix it or delete it.` | The human fixes the file. The agent never edits it. |
| `The snipe state file is not valid. Fix it or delete it.` | Same as above. |
| `is a snapshot ref. Use a CSS selector or a getBy locator.` | Replace the target. The message follows the recipe path. |
| `acts on a bot check. dg snipe never answers one.` | Remove the step. |
| `is the buy target. Only review.buy holds it.` | Move the control to `review.buy`. |
| `fills a card field. dg snipe never fills a card; keep the card saved in the shop.` | Remove the step. |
| `fills a normal field from the credential store. The extension fills a stored value only into a password field. Save this value in the shop account.` | Remove the step and save the value in the shop account. |

## Stop reasons

A run that stops prints `status` and `reason`, sends one alert and leaves the page open. Start no second run before you read the reason.

### `challenge`

The page is a bot check, a queue or a rate limit. In a `direct` run, the shop can also refuse a read of the cart or the product (`403`), or give a web page in place of the file. dg does not check what that page is, so an error page of a busy shop counts too. Only a `404` page does not count. Finish by hand in the open tab. Never retry in a loop.

### `blocked`

A `stopIf` element showed, such as a security code prompt. Read `step`. Finish by hand.

### `off-site`

The page left the `origins` of the recipe. Check the page. Add the origin only when it is the shop.

### `origin-changed`

The `--find` link led to another origin. Use the item URL.

### `stuck`

A target did not match 1 element within 15 s, or the browser did not open the item page. Read `page` and `step`, then repair the target as in `references/recipe.md`.

In a `direct` run, the checkout link did not go on to Shop Pay or to a checkout page within 15 s. The page can still load and can be paid, so look at the newest tab first.

### `buy-target`

A click step points at the buy control through another selector. The run did not click it. Remove the step from the recipe, because only `review.buy` holds that control. With a `getBy` locator dg cannot compare the two on one page, so use CSS selectors for the step and for `review.buy`.

### `total-changed`

The total changed just before the buy click, so dg did not click. The page is open. Check the total, then buy by hand or run again.

### `page-changed`

The item page or the review page changed to another page while dg worked on it, or the Shop Pay page did not show the same order two times. dg did not click there. With `direct`, you can also have paid while dg read the page, so check your orders first. The page is open. Check the item, the quantity and the total, then go on by hand or run again.

### `pay-by-hand`

The Shop Pay page shows the right order, and the total is at or under `--max-total`. The order is NOT placed. Check the item and the total on the page, then click Pay yourself.

### `payment-page`

The checkout link opened, but Shop Pay did not show a checkout within 15 s. The shop can keep its own checkout page, you are signed out of Shop Pay, or the browser gave no clear answer to the link. Finish by hand in the open tab. Do not run again before you check it.

### `item-not-confirmed`

The order line on Shop Pay is not equal to `review.item.text`, or there is more than one line. A target with a field or an element with an `id`, `name` or `autocomplete` in it also gives this reason. The result gives no text of another line, because it can be private. Compare the line in the browser with the item that you want. Change the text only when it is the right item.

### `cart-not-empty`

The cart of the shop holds an item, and the checkout link would add one more. Empty the cart, then run again.

### `cart-not-known`

dg could not read `/cart.js`, so the site is possibly not a Shopify shop. A `direct` recipe cannot run there.

### `variant-not-listed`

The product does not have the variant that `--item` names. Choose the size or color again and copy the address.

### `not-available`

The variant is sold out or not released. For a release, use `--at`.

### `product-not-known`

The shop did not answer for the product file, or gave a file that dg cannot read. Wait some minutes, then do a dry run. If it stays, a `direct` recipe cannot run there.

### `no-tab`

A tab that the run reads was closed or left the tab group. In a `direct` run that is also the item tab while the start page of Shop Pay opens. Look for an open checkout, then run again.

### `not-released`

The first target, or with `direct` the variant, did not show within 120 s after the time. Check the time and the first target.

### `sign-in-needed`

The shop is signed out, or the sign-in failed. Sign in by hand in the browser, then run again. A stored password needs the human to answer the browser question.

### `site-not-allowed`

The human denied the site in the browser. Run again and answer Allow.

### `phi-site`

The site is allowed as PHI. dg snipe does not run there.

### `stopped-by-human`

The human clicked Stop, or closed the last tab of the agent's group. A new run needs a new dg session.

### `no-session`

No dg session or no paired extension. Run `dg agent start`, then `dg doctor snipe`.

### `browser-timeout`

The browser did not answer in time, or in a `direct` run the item page did not load within 15 s. Check the extension, then run again.

### `browser-error`

The browser refused a request, or a reply was not readable. The log line `snipe: the browser answered:` gives the text, for example that the tab group is full. Run `dg pw --ext current` to see the page.

### `already-ordered`

The confirmation shows already, or an order record exists for the found item. Check your orders in the shop.

### `buy-not-ready`

The buy control was not ready. The run sent no click, and the order record says `not-sent`. Run again with `--stop-at-review`.

### `alert-failed`

The armed alert did not arrive, so the run stopped before the wait. With `alert_to` set, check the dg phone contact. With no `alert_to`, check the desktop notice tool with `dg doctor snipe`.

### `state-error`

dg could not write its state file. No buy click was sent. Check the disk and the state folder.

### `unmask-not-ended`

dg could not end the password grant. End it in the browser, then run again.

### `checkout-not-ready`

The review page lacks a `review.ready` target, such as the payment or the address. `step` names it. Save it in the shop account, then run `--stop-at-review` again.

### `quantity-not-one`

The quantity target did not match 1 element, or on Shop Pay its text is not `1` or a form such as `Quantity: 1`, `Qty 1`, `x1` or `1 item`. An `aria-label`, a `title` or a `<label>` on the target also gives this reason, and so does a field or an `id` in it. Set the cart to one item and empty the rest.

### `total-unreadable`

The runner could not read the total. Repair the total target. Its text must be the amount. With `direct`, the target can have no `aria-label`, `title` or `<label>`, and no field and no element with an `id`, `name` or `autocomplete` in it.

### `no-max-total`

The run had no `--max-total`, so it stopped on the review page. This is the design.

### `over-max-total`

The total is above `--max-total`. The agent never raises the limit. The human decides.

### `stop-at-review`

The test drive reached the review page. The recipe is proven for its current hash.

### `missing-target`

A dry run found no match for a target of `pages[0]`. Repair the target.

### `buy-reply-lost`

The buy click was sent and its reply was lost. See [After unknown](#after-unknown).

### `no-confirmation`

The buy click was sent and no confirmation showed in 30 s. See [After unknown](#after-unknown).

### `challenge-after-buy`

A bot check showed after the buy click. Finish by hand in the open tab. See [After unknown](#after-unknown).

## After unknown

`unknown` means the buy click went out and dg cannot tell whether the order exists. Exit code 4.

1. Do not run again for that item.
2. Check the orders and the email in the shop.
3. If the order exists, stop. If it does not, the human decides on one more run with `--allow-repeat`.

## Roll back

1. Delete the recipe file `<data>/snipe/recipes/<shop>.json`. The human does this. No command deletes a recipe.
2. Clear the order record by fixing or deleting `<state>/snipe/state.json`. The human does this. The agent never edits it.
3. Run `dg credentials delete pw/<site>/<name>` to remove a sign-in password.
4. Remove `alert_to` from the dg config with `dg config edit`.

## FAQ

**Why does a timed run need the phone target?** The human can be away from the desk. Only the phone result arms a timed run. A desktop notice never does.

**Can two machines buy on one shop account?** No. They share one cart, and quantity 2 stops both runs. Use one shop account for each machine.

**What if the shop shows a CAPTCHA?** The run stops with `challenge`. The human finishes by hand. dg never answers one.

## Owners

dg maintainers.
