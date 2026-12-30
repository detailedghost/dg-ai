# dg snipe runs a saved shop recipe in the real browser and buys once under a limit

Status: Accepted
Date: 2026-12-20
Topic: Skills

Superseded in part by [ADR 0075](0075-pw-ext-refuses-count-and-a-framed-phi-screenshot-and-revoke-drops-values-approva.md): `count` is a page data verb, so consequence L11 no longer holds.

Related: [ADR 0028](0028-local-default-extension-opt-in.md), [ADR 0035](0035-pw-ext-real-browser.md), [ADR 0072](0072-pw-ext-closes-an-agent-tab-group-at-session-end-and-after-an-hour-idle.md), and [ADR 0081](0081-dg-snipe-stops-at-the-shop-pay-review-page-and-prints-a-notice-before-each-run.md), which adds a recipe that stops for the person.

## Context

- A drop sells out in seconds. A slow run loses the item.
- The human is signed in only in the real browser, not in a fresh one.
- An AI call at the drop moment is slow and costs tokens.
- A purchase must never happen twice.

## Decision

**Command**

- `dg snipe` has three commands: `recipe save <file>`, `recipe show [shop]` and `run <shop> --item <url>`. `run` needs `--ext` and drives the real browser through `dg pw --ext`. A recipe step never uses trusted input.
- A recipe is data. It has four verbs (`open`, `click`, `fill`, `check`) and CSS or `getBy` targets. It holds no code and no secret. One JSON file holds one shop.
- Recipes live in `<dataDir>/snipe/recipes/`. One state file lives in `<stateDir>/snipe/state.json`. Both hold no secret. They move to dg.db when a `snipe_` domain is worth that work. A recipe names a shop, so it never goes into the public repo.
- A run makes no AI call. An agent records a recipe and repairs it. It never acts at the drop moment.
- A run waits in the foreground of one `dg snipe run` process and uses the dg session of its caller. A daemon job is not used: it has a 30 s tick, no dg session and no terminal.
- `dg snipe` adds no `pw --ext` verb, no extension change and no daemon change.

**Hard limits.** No flag, setting, environment variable or recipe key turns one off.

- HL-1 No bot check answers. The run never answers a CAPTCHA and never tries to pass or hide from a bot check, a queue or a rate limit. It stops and alerts the human. A recipe step that acts on a bot check is refused at save. The driver sends nine verbs and never `--trusted`, `eval` or `fetch`.
- HL-2 No secret. No password, card number, CVV or code is in a recipe, a log, a file, an alert or an argument. Sign-in uses the browser session, or `fill --credential pw/<site>/<name>`, where the CLI holds the name only.
- HL-3 One purchase. A run sends the buy click at most once. A lost reply or a missing confirmation ends as `unknown`. A confirmation already on the page stops the run.
- HL-4 Test drive first. A recipe buys only after a run with the same recipe hash reached the review page, read a total and found one buy button, with no buy click.
- HL-5 Buy only under the limit. No limit, a higher total or an unreadable total stops on the review page.
- HL-6 Browser rules. The run never answers a question of the extension. A denied site, a PHI site and a Stop click each end the run. A site in `pw.phi_sites` is refused before any request.

**Buy and test drive**

- The buy rule: `--max-total`, a proven recipe, a readable total (tax and shipping included) at or under the limit, and no order record for the item. `--allow-repeat` on one run allows one more order of an item. No file, setting or recipe key does.
- The order record is written before the buy click. After the click no code path clicks buy again, in this run or in a later run without `--allow-repeat`.
- Two test-drive modes. `--dry-run` loads the recipe, opens the shop and counts the targets of the item page. It changes nothing and proves nothing. `--stop-at-review` runs the whole flow and stops on the review page before the buy click, whatever `--max-total` is. Only a `--stop-at-review` run, or a run with no `--max-total`, that reached the review page proves a recipe. The proof holds the recipe hash, so a repair needs a new test drive.
- The review page has two more checks. `review.ready` lists targets that must show, such as the payment and the shipping address. `review.quantity` must match 1 element. A miss ends `at-review` with `checkout-not-ready` or `quantity-not-one` and no buy click.
- A recipe fills a stored credential only in `signIn`, because the extension fills a stored value only into a password field. The human saves the name, the shipping address and the card in the shop account, and the review checks confirm them. A recipe never holds a card.
- `--find <name>` treats `--item` as a list page and clicks the link with that name when it shows.
- No test drive can prove the confirmation target without a purchase. A wrong target ends the first buy as `unknown`, never as a second click.

**Alerts**

- One alert goes on two channels: a dg phone text to `plugins.snipe.settings.alert_to`, and one desktop notice for each alert. A failed alert or notice never changes a status.
- With a phone target set, only the phone result can stop a timed run before the wait. With no phone target, the desktop notice arms the run and a failed notice stops it. The human chose this on 2026-12-21 and sits at the browser for a drop.
- The helper in `pkg/common/src/node/notice.ts` starts the tool of the platform with an argument array and no shell. The text is never part of a script text. It never throws, and it returns `sent`, `failed` or `off`.

**Timing**

- The run prepares 120 s before the time and watches for 120 s. It reloads once at the time with no jitter, then once each 5 s plus or minus up to 1 s at random, at most 25 reloads in a run.
- The jitter spreads the load on the shop. The reload jitter is not a way to hide from a bot check, and it changes no stop rule.

**Allow rule**

- `dg doctor snipe` proposes `Bash(dg snipe:*)` and the skill names it, so a purchase run can start with no tool question. The guards are `--max-total`, the proof and the one-buy rule. The skill takes `--max-total` and `--allow-repeat` only from the words of the human.
- The rule never covers `dg pw-code`. It does not cover `dg bg run`, which starts a timed run and has its own allow rule from `dg doctor bg`. With both rules a timed purchase run also starts with no tool question.

**Checks**

- The first real shop and item are a manual check by the human (H4). No test, fixture, CI job or agent run opens that shop, and no recipe for it is committed.

## Consequences

- L1: `pw --ext` has no `wait` verb, and a new verb needs an ADR. The run waits by a poll with `count`.
- L2: A click answers at once when the target is missing or disabled. That makes the send-once rule safe.
- L3: A snapshot ref ends with its snapshot. A recipe uses CSS selectors and `getBy` locators only.
- L4: `eval` fails under a strict page policy. The run reads the total from a `count` label, which an `aria-label` can replace and which is cut at 80 characters.
- L5: Each verb is one relay request with a 120 s default limit. No one measured the round trip. A human check (H1) measures it.
- L6: The run needs the dg session of its caller. A session claim ends 24 hours after its last socket, so `--at` is at most 23 hours ahead. `dg daemon stop` or `restart` ends the run.
- L7: The extension closes the tabs the agent opened when the session ends, and closes the group after 60 minutes idle ([ADR 0072](0072-pw-ext-closes-an-agent-tab-group-at-session-end-and-after-an-hour-idle.md)). A tab that the human handed over from the popup stays. The run never sends `close`.
- L8: The browser asks about each new site, and no answer in 60 s is a refusal. The prepare phase is where the questions come.
- L9: `fill --credential` needs an `unmask` grant from the human, which lasts 1 to 60 minutes. A sign-in from the credential store works only while the human is at the browser.
- L10: After a Stop click every later verb of the session fails. The run ends, and a new run needs a new dg session.
- L11: A PHI site refuses the page data verbs. `count` is not one, so the run sends one `selection` request in the prepare phase as its gate.
- L12: A step inside an iframe needs a frame ref, which a recipe cannot hold. A shop with a cart, checkout or buy button in an iframe stops with `stuck`.
- L13: A timed run that starts more than 60 minutes ahead opens a new tab in the second prepare phase. The `unmask` grant and the place of a handed-over tab do not survive that wait.
- L14: A dry run changes nothing, so it cannot reach the cart, checkout or review page. It reports each later step as `not-reached`.
- A shop whose buttons ignore synthetic clicks cannot be sniped. The run stops with `stuck` and the human finishes by hand.
- `dg snipe` is TypeScript in `pkg/skills-cli` and moves with the other commands in stage 3 of [ADR 0058](0058-dg-moves-to-c-nativeaot-in-stages.md).

## Diagram

```mermaid
flowchart TD
    L["load: flags, recipe, proof, order record, lock"] --> P["prepare: open, checks, sign-in"]
    P --> W["wait: timed run only"]
    W --> T["watch: reload, poll the first target"]
    P --> G
    T --> G["pages: send each step once"]
    G --> R["review: read the total, probe the buy target"]
    R --> Q{"buy mode, proven, total at or under the limit?"}
    Q -->|yes| B["write order record, one buy click"]
    Q -->|no| S["stop on the review page and alert"]
    B --> E["end: print result, alert on both channels"]
    S --> E
    L -.->|"bad flag, recipe or proof"| X["refuse, no request"]
    P -.->|"bot check, off-site, PHI, Stop"| S
```

## Other options

- **A daemon job.** It has a 30 s tick, no dg session and no terminal, so it cannot hit a set second or drive the browser.
- **One `dg pw --ext` process per step.** It adds a process start to the hot path and shows the arguments in the process list.
- **A local Playwright browser.** The human is not signed in there, and cannot take over at once.
- **An AI agent at the drop moment.** It is slow, costs tokens and can act on a page it misreads.
- **A new `pw --ext` wait verb.** A new verb needs its own ADR and an extension change. A poll with `count` is enough.

## References

- [pkg/skills-cli/src/pw/ext.ts](../../pkg/skills-cli/src/pw/ext.ts)
- [pkg/common/src/node/clipboard.ts](../../pkg/common/src/node/clipboard.ts)
