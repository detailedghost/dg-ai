---
covers: ["pkg/skills-cli/src/snipe/**","plugins/dg/skills/snipe/**","pkg/common/src/node/notice.ts"]
---

[ADR 0074](../../docs/adr/0074-dg-snipe-runs-a-saved-shop-recipe-in-the-real-browser-and-buys-once-under-a-limi.md)

- `dg snipe run` needs `--ext`, makes no AI call and waits in its own process. Never start it as a daemon job.
- A recipe has four verbs (`open`, `click`, `fill`, `check`) and CSS or `getBy` targets. It holds no code, no secret and no snapshot ref.
- The driver of a click recipe sends nine verbs. A `direct` recipe has its own list (ADR 0081). Never send `--trusted` or `eval`, never send `fetch` from a click recipe, and never act on a bot check, a queue or a rate limit page. Stop and alert.
- Never put a password, card number, CVV or code in a recipe, log, file, alert or argument. Use `fill --credential pw/<site>/<name>`.
- Refuse a site in `pw.phi_sites` before any request. A denied site, a PHI site and a Stop click end the run.
- Click buy only with `--max-total`, a proven recipe, a readable total at or under the limit and no order record for the item.
- A proof needs the same recipe hash and a run that reached the review page, read a total and found one buy button with no buy click. A `--dry-run` proves nothing.
- Write the order record before the buy click. After the click nothing clicks buy again. A missing confirmation ends as `unknown`.
- Only `--allow-repeat` on one run allows one more order of an item. No setting, env var or recipe key does.
- Send each alert on the phone and on the desktop. A failed alert never changes a status. Only the phone result gates a timed run.
- `sendDesktopNotice` starts the tool with an argument array and no shell, keeps text out of script text and never throws.
- Reload once at the time, then each 5 s plus or minus up to 1 s at random, at most 25 times. Jitter never changes a stop rule.
- The allow rule is `Bash(dg snipe:*)`. Never cover `dg pw-code`.
- A recipe fills a stored credential only in `signIn`. Never fill a name, an address or a card from the credential store. The shop account holds them, and `review.ready` checks that the review page shows them.
