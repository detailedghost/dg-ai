# Snipe: timed drop purchase skill — Initial Notes

## Purpose
Add the command `dg snipe` and the skill /dg:snipe. A human walks a shop once and an agent saves the steps as a recipe for that shop. At a set time `dg snipe run` drives the human's real browser through `dg pw --ext` with no AI call: it checks the sign-in, adds the item to the cart, goes to the order review page, and clicks buy one time only when the order total is at or under `--max-total`. In every other case it stops, leaves the page open and alerts the human. It never answers a bot check, never holds a secret and never buys twice.

## Scope
### Included
- `dg snipe recipe save <file>` and `dg snipe recipe show [shop]`: a per-shop recipe as JSON, checked and stored outside the repo (see OPEN-1 and OPEN-2)
- `dg snipe run <shop> --item <url> --ext [--at <time>] [--max-total <amount>] [--dry-run | --stop-at-review] [--allow-repeat]`
- `--dry-run`: open the shop, check the sign-in and each step target of the item page, change nothing, and report each step as `found`, `missing`, `ambiguous` or `not-reached` (see OPEN-4)
- `--stop-at-review`: run the whole flow for real and stop on the review page before the buy click, whatever `--max-total` is; the cart and the review page stay open (see OPEN-4 and OPEN-9)
- Buy by default, but only with `--max-total`, a proven recipe, a readable total (tax and shipping included) at or under the limit, and no order record for the item (see OPEN-5 and OPEN-6)
- One buy click per run, an order record written before the click, and the end state `unknown` with no second click when no confirmation is seen
- A timed run: prepare early, wait in the foreground of the process, act at the given second, and watch for the item for 120 s with bounded reloads (see OPEN-7)
- Stop and alert on a bot check, a queue, a rate limit page, an off-site page, a missing step, a lost sign-in, a denied site, a PHI site and a Stop click
- An alert through dg phone to `plugins.snipe.settings.alert_to` (see OPEN-3)
- Sign-in through the browser session, or through `fill --credential pw/<site>/<name>` from the dg credential store in the recipe `signIn` steps
- The skill /dg:snipe: record a recipe with the human, test drive it, start a run, relay the result, and repair a recipe; AI works only there, never in a run
- A fake shop for tests: the specs call it in process, and one script serves it on 127.0.0.1 for the human-run checks with the real extension
- A new ADR pair, a runbook, and the doc rows for the new skill and command
- Skill token budget: raise `descriptions` with a Budget-Increase line in the build PR body (see Token Budget Impact)
### Excluded
- Any CAPTCHA answer, any step on a bot check, and any way around a queue or a rate limit
- Trusted input through the debugger (`--trusted`), `eval`, `fetch`, cookie and storage writes, and `dg pw-code` in a run (see OPEN-8)
- A password, card number, CVV or one-time code in a recipe, a file, a log, an alert or a command argument
- A new `pw --ext` verb, any extension change and any daemon change
- A local Playwright mode; `dg snipe run` works only with `--ext`
- An AI call during a run
- A daemon job or another scheduler; the run waits in its own process (see Limits From The Code, L6)
- More than one item or more than one buy click in a run, and two runs at the same time
- A retry after the buy click, and canceling or changing an order
- A setting, an environment variable or a recipe key that turns on a buy, raises the limit or allows a repeat
- A desktop notice helper; dg has none today (see OPEN-3)
- A native C# version of `dg snipe`; the command is TypeScript in pkg/skills-cli, as docs/contributing.md says, and it moves with the other commands in stage 3 of ADR 0058
- A real purchase in any test, and any real-shop run by an agent during the build
- Any real shop, item, price, person, phone handle, email or personal path in code, tests, fixtures, skill text, docs, commits or the PR
