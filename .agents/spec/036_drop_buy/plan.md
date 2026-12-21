---
feature: "Snipe: timed drop purchase skill"
feature_snake_case: drop_buy
date: "2026-12-20"
version: "1.0"
status: in-progress
current_slice: 7
pr_strategy: single
slices:
  - id: 1
    name: "snipe-adr"
    depends_on: []
    files: ["docs/adr/**", ".agents/decisions/**"]
    agents:
      primary: dg:lore
      confidence: high
      complexity: medium
      qa: [dg:security]
  - id: 2
    name: "recipe-store"
    depends_on: [1]
    files: ["pkg/skills-cli/src/snipe/**", "pkg/skills-cli/src/commands/snipe.ts", "pkg/skills-cli/src/register-all.ts", "pkg/skills-cli/src/completion/tree.json", "pkg/skills-cli/src/doctor/registry.ts", "pkg/skills-cli/__tests__/snipe-*.spec.ts", "pkg/skills-cli/__tests__/snipe-fixtures.ts", "pkg/skills-cli/__tests__/lazy-commands.spec.ts", "pkg/skills-test/__tests__/cli-smoke.spec.ts", ".gitleaks.toml"]
    agents:
      primary: dg:js
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:security]
  - id: 3
    name: "dry-run"
    depends_on: [2]
    files: ["pkg/skills-cli/src/snipe/**", "pkg/skills-cli/src/commands/snipe.ts", "pkg/skills-cli/src/completion/tree.json", "pkg/skills-cli/__tests__/snipe-*.spec.ts", "pkg/skills-cli/__tests__/snipe-fixtures.ts", "pkg/skills-cli/__tests__/snipe-shop.ts", "pkg/skills-cli/__tests__/pw/lazy-graph.spec.ts", "pkg/skills-cli/src/pw/ext.ts", "scripts/snipe-fake-shop.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:security]
  - id: 4
    name: "run-to-review"
    depends_on: [3]
    files: ["pkg/skills-cli/src/snipe/**", "pkg/skills-cli/src/commands/snipe.ts", "pkg/skills-cli/src/completion/tree.json", "pkg/skills-cli/__tests__/snipe-*.spec.ts", "pkg/skills-cli/__tests__/snipe-fixtures.ts", "pkg/skills-cli/__tests__/snipe-shop.ts", "scripts/snipe-fake-shop.ts", "pkg/common/src/node/notice.ts", "pkg/common/src/node/index.ts", "pkg/common/__tests__/notice.spec.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:security]
  - id: 5
    name: "timed-drop"
    depends_on: [4]
    files: ["pkg/skills-cli/src/snipe/**", "pkg/skills-cli/src/commands/snipe.ts", "pkg/skills-cli/src/completion/tree.json", "pkg/skills-cli/__tests__/snipe-*.spec.ts", "pkg/skills-cli/__tests__/snipe-fixtures.ts", "pkg/skills-cli/__tests__/snipe-shop.ts", "scripts/snipe-fake-shop.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:qa-perf]
  - id: 6
    name: "buy-under-limit"
    depends_on: [5]
    files: ["pkg/skills-cli/src/snipe/**", "pkg/skills-cli/src/commands/snipe.ts", "pkg/skills-cli/src/completion/tree.json", "pkg/skills-cli/__tests__/snipe-*.spec.ts", "pkg/skills-cli/__tests__/snipe-fixtures.ts", "pkg/skills-cli/__tests__/snipe-shop.ts", "scripts/snipe-fake-shop.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:security]
  - id: 7
    name: "snipe-skill-docs"
    depends_on: [6]
    files: ["plugins/dg/skills/snipe/**", "plugins/dg/skills/README.md", "README.md", "docs/install.md", "docs/DEVELOPER.md", "docs/config.md", "docs/runbooks/snipe.md", "docs/runbooks/snipe-final-check.md", "docs/runbooks/INDEX.md", "docs/adr/**", ".agents/decisions/**", "pkg/common/__tests__/installed-skill-files.ts", "pkg/skills-test/__tests__/snipe-skill.spec.ts", "pkg/skills-test/__tests__/skill-index-docs.spec.ts", "pkg/skills-cli/src/snipe/doctor.ts", "scripts/skill-token-budgets.json"]
    agents:
      primary: dg:lore
      confidence: high
      complexity: medium
      qa: [dg:qa-writer, dg:security]
execution:
  profile: balance
---

# Snipe: timed drop purchase skill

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
- A timed run: prepare early, wait in the foreground of the process, act at the given second, and watch for the item for 120 s with bounded reloads that have a small random spread (see OPEN-7)
- Stop and alert on a bot check, a queue, a rate limit page, an off-site page, a missing step, a lost sign-in, a denied site, a PHI site and a Stop click
- An alert on two channels: a dg phone text to `plugins.snipe.settings.alert_to`, and a desktop notice through a new shared helper in pkg/common (see OPEN-3)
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
- A setting for the desktop notice, and markup, sound or buttons in a notice; the helper sends plain text when a tool exists
- A native C# version of `dg snipe`; the command is TypeScript in pkg/skills-cli, as docs/contributing.md says, and it moves with the other commands in stage 3 of ADR 0058
- A real purchase in any test, and any real-shop run by an agent during the build
- Any real shop, item, price, person, phone handle, email or personal path in code, tests, fixtures, skill text, docs, commits or the PR

### Slice 1 — snipe-adr

#### Engineering
- [x] Before any text, read `## Hard Limits`, `## Design`, `## Limits From The Code` and `## Open Decisions` in this plan
- [ ] Rebase on origin/master after PR B (bundle 035) merges, so `dg adr new` picks a free number
- [x] Run `dg adr new` with the title `dg snipe runs a saved shop recipe in the real browser and buys once under a limit`, `--topic Skills`, `--covers "pkg/skills-cli/src/snipe/**"`, `--covers "plugins/dg/skills/snipe/**"` and `--covers "pkg/common/src/node/notice.ts"`
- [x] Set `Status: Proposed` in the ADR; slice 7 changes it to Accepted
- [x] ADR Context, at most 6 bullets: a drop sells out in seconds; the human is signed in only in the real browser; an AI call at the drop moment is slow and costs tokens; a purchase must never happen twice
- [x] ADR Decision: the command `dg snipe` with `recipe save`, `recipe show` and `run`, and the rule that `run` needs `--ext`
- [x] ADR Decision: a recipe is data with four verbs (`open`, `click`, `fill`, `check`) and CSS or `getBy` targets; it holds no code and no secret
- [x] ADR Decision: a run makes no AI call
- [x] ADR Decision: a run waits in the foreground of one `dg snipe run` process and uses the dg session of its caller; state why a daemon job is not used (30 s tick, no session, no terminal)
- [x] ADR Decision: one bullet for each of the six items of `## Hard Limits`
- [x] ADR Decision: the buy rule: `--max-total`, a proven recipe, a readable total at or under the limit, and no order record for the item
- [x] ADR Decision: the order record is written before the buy click, and after it no code path clicks buy again
- [x] ADR Decision: the two test-drive modes and the rule that proves a recipe
- [x] ADR Decision: where recipes and the state file live, and that both hold no secret
- [x] ADR Decision: the alert path: one dg phone text and one desktop notice for each alert; a failed alert or notice never changes a status; a timed run needs the phone target, and only the phone result can stop it before the wait
- [x] ADR Decision: the desktop notice helper in pkg/common/src/node/notice.ts: it starts a tool with an argument array and no shell, the text is never part of a script text, and it never throws
- [x] ADR Decision: the reload rule: one reload at the time with no jitter, then one each 5 s plus or minus up to 1 s at random, at most 25 in a run; state that the jitter spreads the load on the shop and is not a way to hide from a bot check
- [x] ADR Decision: the allow rule: `dg doctor snipe` proposes `Bash(dg snipe:*)` and the skill names it, so a purchase run can start with no tool question; the guards are `--max-total`, the proof and the one-buy rule
- [x] ADR Decision: the allow rule of the skill never covers `dg pw-code`; it does not cover `dg bg run`, which starts a timed run and has its own allow rule from `dg doctor bg`, so with both rules a timed purchase run also starts with no tool question
- [x] ADR Decision: `dg snipe` adds no `pw --ext` verb, no extension change and no daemon change
- [x] ADR Consequences: one bullet for each item L1 to L14 of `## Limits From The Code`
- [x] ADR Other options, one line each on why it lost: a daemon job; one `dg pw --ext` process per step; a local Playwright browser; an AI agent at the drop moment; a new `pw --ext` wait verb
- [x] ADR Diagram: one mermaid flowchart of the run phases: load, prepare, wait, watch, pages, review, then buy or stop
- [x] Write the decision file with at most 25 non-blank lines of rules that an agent can check in code
- [x] Write the answer of each `[RESOLVED]` item of `## Open Decisions` in the ADR
- [x] Run `dg adr index`, then `dg adr lint --changed`
- [x] Use placeholders such as `<shop>` and `shop.example.test`; name no real shop, item, price, person or phone handle

#### Testing Criteria
##### Contracts
- [x] Contract: `dg adr lint --changed` exits 0
- [x] Contract: docs/adr and .agents/decisions each hold one new file with the same file name, and the decision file has `covers` with `pkg/skills-cli/src/snipe/**`, `plugins/dg/skills/snipe/**` and `pkg/common/src/node/notice.ts`
- [x] Contract: a second run of `dg adr index` changes neither `docs/adr/toc.md` nor `.agents/decisions/README.md`
- [x] The decision file has at most 25 non-blank lines
- [x] The ADR holds the line `Status: Proposed`
- [x] The ADR Decision section holds one bullet for each of the six hard limits
- [x] The ADR names `--dry-run`, `--stop-at-review`, `--max-total` and `--allow-repeat`
- [x] The ADR holds the allow rule `Bash(dg snipe:*)`, the sentence that a purchase run can start with no tool question, and the three guards
- [x] The ADR holds the sentence that the reload jitter is not a way to hide from a bot check
- [x] The ADR names both alert channels and says that only the phone result can stop a timed run
- [x] The ADR has the sections Context, Decision, Consequences, Diagram and Other options
- [x] A search of the two new files finds no real shop, item, price, person, phone handle, email or home path

#### Acceptance Criteria
- [x] Given the new ADR, when a builder reads the Decision section, then each hard limit of this plan is there as a rule
- [x] Given the decision file, when `dg adr relevant pkg/skills-cli/src/snipe/run.ts --json` runs, then the new record is in the list
- [x] `dg adr lint --changed` passes

### Slice 2 — recipe-store

#### Engineering
- [x] Before any code, read `## Hard Limits`, `## Design`, `## Code Structure`, `## Reuse`, `## Open Decisions`, `## Assumptions`, `## Test Plan` and `## Privacy Rules` in this plan
- [x] Write the Contracts tests of this slice first and see them fail
- [x] Add pkg/skills-cli/src/snipe/recipe.ts for pure logic: the `Recipe` type, `parseRecipe(value)`, `recipeHash(recipe)` and the limits
- [x] `parseRecipe` accepts exactly the keys of `### Recipe format`; an unknown key at any level fails with `recipe.<path> is not a recipe key`
- [x] `version` must be 1; another value fails with `recipe.version must be 1`
- [x] `shop` must match `^[a-z0-9][a-z0-9-]{0,39}$`
- [x] `origins` holds 1 to 4 values; each must pass `isSiteKey` from @dg/common; the scheme is `https`, or `http` only on `127.0.0.1` or `localhost`
- [x] A target is a CSS selector or a `getBy` locator of at most `PW_EXT_MAX_TARGET_BYTES` bytes
- [x] A target that is a snapshot ref (`^(f\d+)?e\d+$`) fails with `recipe.<path> is a snapshot ref. Use a CSS selector or a getBy locator.`
- [x] A page step has `name`, `verb` and the fields of its verb: `click` and `check` take `target`; `fill` takes `target` and `value`; `open` takes `url`
- [x] The url of an `open` step must have an origin that is in `origins`
- [x] A `signIn` step is a page step whose `fill` takes exactly one of `value` and `credential`
- [x] `credential` must pass `parsePwExtCredentialRef` from @dg/common; a `credential` in `pages` fails
- [x] `value` has at most 200 characters
- [x] Refuse a `fill` with `value` when its `name` or `target` matches `/pass(word|wd)?|secret|token|card|cvv|cvc|security.?code|ssn|iban|routing|account.?number|otp|one.?time/i`, with `recipe.<path> looks like a secret field. A recipe holds no secret. Use credential in signIn, or let the browser session hold it.`
- [x] Refuse a `value` that holds 13 to 19 digits after spaces and dashes are removed
- [x] Refuse a `value` for which `looksLikeOpaqueId` from @dg/common is true
- [x] Refuse an acting target or step name (page steps, signIn steps and `review.buy`) that matches `/captcha|turnstile|arkose|px-captcha|challenge-form|cf-chl|queue-it|verify.?human|not.?a.?robot/i`, with `recipe.<path> acts on a bot check. dg snipe never answers one.`
- [x] The bot check rule does not apply to `stopIf`, `signedIn`, `review.total` and `review.confirmation`, because the runner only counts them
- [x] Limits: at most 12 pages, 40 page steps in total, 8 signIn steps and 4 stopIf entries; a page has at least one step
- [x] `review.total` has `target`, `currency` (1 to 5 characters) and `decimal` (`.` or `,`); `review.buy`, `review.confirmation` and `signedIn` are targets
- [x] `drop.reload` is a boolean; a missing `drop` reads as `{ reload: true }`
- [x] `recipeHash` is the SHA-256, as 64 hex characters, of the checked recipe written as JSON with sorted keys
- [x] Add pkg/skills-cli/src/snipe/store.ts for the recipe files and the state file
- [x] Recipe files: `<dataDir>/snipe/recipes/<shop>.json` from `resolveDgPaths()`; make the folder with `ensurePrivateDir`; write with `writeFileAtomic` and mode 0600 (see OPEN-2)
- [x] State file: `<stateDir>/snipe/state.json` with `{ version: 1, proofs: {}, orders: [] }`; each read-change-write runs inside `withFileLock`; write with `writeFileAtomic` and mode 0600
- [x] A state file with another `version` fails with `The snipe state file has version <n>. This dg reads version 1.`; a state file that is not JSON fails; neither is ever replaced
- [x] Build no path by hand outside `resolveDgPaths()`; dg-home-paths.spec.ts checks this
- [x] Add pkg/skills-cli/src/snipe/index.ts with `runSnipe(sub, args, options, deps)`; it prints JSON through one `write` seam; `SnipeDeps` holds `write`, `now`, `sleep`, `paths` and `env`
- [x] `dg snipe recipe save <file>`: read the file, check it, refuse a PHI origin, store it, and print `{ shop, hash, pages, steps, proven }`
- [x] `recipe save` refuses a recipe when `isPhiSite(origin, readDgToml(env).pw.phi_sites)` is true for an origin, with `<origin> is in pw.phi_sites. dg snipe does not run on a PHI site.`
- [x] `recipe save` of a shop that exists replaces its file; a proof holds a hash, so a changed recipe is not proven
- [x] `dg snipe recipe show`: print `{ recipes: [{ shop, origins, pages, steps, hash, proven, provenAt }] }` sorted by shop
- [x] `dg snipe recipe show <shop>`: print `{ recipe, hash, proven, provenAt }`; an unknown shop fails with `No recipe is saved for <shop>.`
- [x] `proven` is true only when `state.proofs[shop].hash` equals the hash of the stored recipe
- [x] No output of a recipe verb holds a file path or a home folder
- [x] Add pkg/skills-cli/src/commands/snipe.ts with `registerSnipe(program)`: the group `recipe` with `save <file>` and `show [shop]`; each action lazy-imports `../snipe`; keep to the static imports that lazy-commands.spec.ts allows
- [x] Call `registerSnipe` in pkg/skills-cli/src/register-all.ts right after `registerSniff`, and add `snipe` at the same place in `GOLDEN_COMMANDS` of lazy-commands.spec.ts
- [x] Regenerate pkg/skills-cli/src/completion/tree.json with `bun scripts/completion-trees.ts` and run its `--check`
- [x] Add pkg/skills-cli/src/snipe/doctor.ts with `snipeChecks = [...extensionChecks, allowRuleCheck("snipe")]`, and register the key `snipe` in pkg/skills-cli/src/doctor/registry.ts (see OPEN-10)
- [x] Refuse a page step or a signIn step whose `target` equals `review.buy`, with `recipe.<path> is the buy target. Only review.buy holds it.`
- [x] Add `snipe` to the command list of pkg/skills-test/__tests__/cli-smoke.spec.ts
- [x] Add pkg/skills-cli/__tests__/snipe-fixtures.ts: `validRecipe()` returns a recipe for `http://127.0.0.1:4173` with the pages `item`, `cart` and `checkout`; `tempHome()` gives a temp `DG_HOME`
- [x] When gitleaks flags the card-like test value, add an allowlist entry for pkg/skills-cli/__tests__/snipe-fixtures.ts only, as the clockout change did

#### Testing Criteria
##### Contracts
- [x] Contract: `parseRecipe(validRecipe())` returns the recipe, and `recipeHash` gives 64 hex characters that stay the same when the key order of the input changes
- [x] Contract: `recipe save` prints exactly the keys `shop`, `hash`, `pages`, `steps` and `proven`; the stored file has mode 0600 in a folder with mode 0700
- [x] Contract: `recipe show` prints `{ recipes }` with the keys `shop`, `origins`, `pages`, `steps`, `hash`, `proven` and `provenAt` for each recipe; `recipe show <shop>` prints `{ recipe, hash, proven, provenAt }`
- [x] Contract: each check error names the failing path as `recipe.<path>`, exits 1 and writes no file
- [x] An unknown key fails at the top level, in a page, in a step and in `review`
- [x] `version` 2 fails
- [x] Shop `Shop_A` fails; shop `shop-a` passes
- [x] No origin and 5 origins each fail; `http://shop.example.test` fails; `http://127.0.0.1:4173` and `https://shop.example.test` pass
- [x] The targets `e12` and `f1e3` fail with the snapshot ref message; `#buy` and a `getByRole` locator pass
- [x] An `open` step with a url on another origin fails
- [x] A `fill` with both `value` and `credential` fails; a `fill` with neither fails
- [x] A `credential` in `pages` fails; one in `signIn` passes; a name that `parsePwExtCredentialRef` refuses fails
- [x] A `fill` named `Password` with a `value` fails with the secret message; so do the targets `#card-number` and `input[name=cvv]`
- [x] The value `4111 1111 1111 1111` fails; the values `2` and `Large` pass
- [x] A value for which `looksLikeOpaqueId` is true fails
- [x] A click step with the target `iframe[src*=recaptcha]` fails with the bot check message; the same target in `stopIf` passes
- [x] A `review.buy` target that holds `captcha` fails
- [x] 13 pages fail; 41 page steps fail; 9 signIn steps fail; 5 stopIf entries fail; a page with no step fails
- [x] The decimal `;` fails; a currency of 6 characters fails
- [x] A recipe with no `drop` reads as `drop.reload` true
- [x] `recipe save` with an origin that is in `pw.phi_sites` fails with the PHI message and writes no file
- [x] `recipe save` of a changed recipe gives a new hash, and `recipe show <shop>` prints `proven: false` while the state file holds a proof for the old hash
- [x] A state file with `version: 2` fails with the version message, and the bytes of the file do not change
- [x] `recipe show` with no recipe prints `{ recipes: [] }`; `recipe show` of an unknown shop fails with its message
- [x] No output and no error of a recipe verb holds the temp home path
- [x] `GOLDEN_COMMANDS` holds `snipe`, and `bun scripts/completion-trees.ts --check` passes
- [x] doctor-coverage.spec.ts passes with no change to that file: `snipe` has doctor checks and an `allow-rule` check, and the proposed rule is `Bash(dg snipe:*)`
- [x] A page step whose target equals `review.buy` fails with the buy target message
- [x] The static imports of commands/snipe.ts are only those that lazy-commands.spec.ts allows
- [x] No spec reads or writes outside its temp home
- [x] Fixtures, test names and test data follow `## Privacy Rules`

#### Acceptance Criteria
- [x] Given a recipe file that passes every rule, when `dg snipe recipe save <file>` runs, then the recipe is stored and `dg snipe recipe show` lists the shop with `proven: false`
- [x] Given a recipe with a password value, a card number or an unknown key, when `recipe save` runs, then it exits 1, names the path and stores nothing
- [x] Given a recipe step that acts on a bot check, when `recipe save` runs, then it is refused
- [x] Given a shop in `pw.phi_sites`, when `recipe save` runs, then it is refused
- [x] `bun test` passes in pkg/skills-cli and pkg/skills-test, `bun run lint` is clean, and `bun scripts/completion-trees.ts --check` passes

### Slice 3 — dry-run

#### Engineering
- [x] Before any code, read `## Hard Limits`, `## Design`, `## Code Structure`, `## Limits From The Code`, `## Reuse`, `## Assumptions`, `## Test Plan` and `## Privacy Rules` in this plan
- [x] Write the Contracts tests of this slice first and see them fail
- [x] Add pkg/skills-cli/__tests__/snipe-shop.ts: one fake shop, `shopFetch(request, state)`, that returns HTML for `/item`, `/cart`, `/sign-in`, `/checkout`, `/review`, `/confirmation`, `/captcha` and `/wait`
- [x] The fake shop state holds `releaseAt`, `signedIn`, `cart`, `orders` (a count) and `total` (a text), and the switches `soldOut`, `captchaOn` (a page name), `rateLimited` and `offSite`
- [x] Each action in the fake shop is a link or a form with one button, so one click makes one request
- [x] `POST /buy` adds 1 to `orders` and answers with a redirect to `/confirmation`
- [x] Add `fakeExt(shop, options)` to snipe-fixtures.ts: a fake `ExtClient` for `ExtDeps.connect`; it keeps one current URL, loads the HTML from `shopFetch` into happy-dom, and answers `open`, `reload`, `current`, `selection`, `count`, `click`, `fill`, `check` and `unmask` requests
- [x] Copy the reply formats of the extension exactly: read `count()`, `click()`, `fill()` and `describe()` in pkg/extension/lib/features/pw-ext-page.ts and the `### Page` block in pkg/extension/lib/background/pw-ext.ts
- [x] The fake records every request in order with the fake clock time, and gives `requests()`, `verbs()` and `buyPosts()`
- [x] Fault switches of the fake: `failNext(verb, text)`, `swallowNext(verb)` (the page acts and no reply comes), `stop()`, `denySite()` and `phi()`; copy the exact error texts from pkg/extension/lib/background
- [x] No spec opens a network socket or a browser; the fake calls `shopFetch` as a function
- [x] Add scripts/snipe-fake-shop.ts: `Bun.serve` on `127.0.0.1` with `--port` (default 4173) that serves `shopFetch`; `--recipe` prints a recipe for that origin on stdout; `--release-in <seconds>` sets `releaseAt`
- [x] The script imports the shop from pkg/skills-cli/__tests__/snipe-shop.ts; it is a developer tool and no release file holds it
- [x] Run `dg adr relevant pkg/skills-cli/src/pw/ext.ts --json` and read the listed decisions before the next item
- [x] Export the default `ExtDeps` object of pkg/skills-cli/src/pw/ext.ts as `DEFAULT_EXT_DEPS`; change nothing else in that file, so `runExt` behaves as before
- [x] Add pkg/skills-cli/src/snipe/driver.ts: `createDriver(deps)` returns `send(verb, args, timeoutMs)`; it calls `runExt` from `../pw/ext` in process with `["--ext", verb, ...args]`, a `ClientEnv` that captures `out` and `err`, and the deps `{ ...DEFAULT_EXT_DEPS, onInterrupt }`
- [x] The driver allows only the verbs `open`, `reload`, `current`, `selection`, `count`, `click`, `fill`, `check` and `unmask`; another verb throws before any request
- [x] The driver never passes `--trusted`, `--value-env`, `--value-stdin`, `--values`, `--session` or `--tab`
- [x] The driver ends a call at its deadline through the `onInterrupt` seam of `ExtDeps`, so `runExt` sends the cancel frame and closes the client; the call then has the class `timeout`
- [x] Deadlines: 5 s for `current`, `selection` and `count`; 15 s for `click`, `fill` and `check`; 30 s for `reload`; 75 s for `open` and `unmask`, which can wait on a question in the browser
- [x] The driver gives each reply a class: `ok`, `not-found`, `ambiguous`, `disabled`, `stopped-by-human`, `phi-site`, `site-not-allowed`, `no-session`, `timeout` or `browser-error`; a text it does not know is `browser-error`
- [x] `parseCount(text)` returns `{ matches, label }`; `label` is the quoted text of the first listed element; a reply it cannot parse throws, and the caller treats that as `browser-error`
- [x] `parseCurrent(text)` returns `{ url, title }` from the `### Page` block
- [x] Add `snipe/driver.ts` to the importer list in pkg/skills-cli/__tests__/pw/lazy-graph.spec.ts, and add a case there: commands/snipe.ts does not statically reach playwright-core
- [x] Add pkg/skills-cli/src/snipe/run.ts with `runRecipe(recipe, options, deps)`; `deps` holds the driver, `now`, `sleep`, the state store and the alert sender
- [x] Register `dg snipe run <shop>` with `--item <url>` (required), `--at <time>`, `--max-total <amount>`, `--dry-run`, `--stop-at-review`, and `--ext` through `addExtOption`; regenerate tree.json and run its `--check`
- [x] Without `--ext`, `run` exits 1 with `dg snipe run drives your real browser. Pass --ext.` and makes no request
- [x] With `--ext`, `run` calls `assertExtensionInstalled("dg snipe run")` before any request
- [x] `--dry-run` with `--stop-at-review` exits 1 with `Use --dry-run or --stop-at-review, not both.`
- [x] `--item` must be an `https` URL, or an `http` URL on `127.0.0.1` or `localhost`, with an origin in the recipe `origins`; else `--item is not on a site of the <shop> recipe.`
- [x] `--at` must match `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$`, else `--at needs a time with an offset, such as 2027-01-15T18:00:00-05:00.`; a time that is not after now fails with `--at is in the past.`
- [x] `--max-total` must match `^\d+(\.\d{1,2})?$`, else `--max-total needs a plain amount such as 250 or 249.99.`
- [x] In this slice a run without `--dry-run` exits 1 with `Only --dry-run works in this build.`; slice 4 removes that message
- [x] Every run takes the run lock with `withFileLock` on `<stateDir>/snipe/run`; a held lock exits 2 with `Another dg snipe run is active.`
- [x] The dry run sends only `open`, `current`, `selection` and `count`
- [x] Dry run step 1: refuse an origin in `pw.phi_sites` before any request, with the message of `recipe save`
- [x] Dry run step 2: `open <item>`, then `current`; an origin that is not in `origins` ends with reason `off-site`
- [x] Dry run step 3: the PHI probe of `### PHI probe`; a PHI refusal ends with reason `phi-site` before any `count`
- [x] Dry run step 4: the challenge check of `### Challenge check`; a match ends with reason `challenge`
- [x] Dry run step 5: `count <signedIn>`: 1 match is `found`, no match is `missing`, 2 or more is `ambiguous`
- [x] Dry run step 6: `count` the target of each step of `pages[0]`; an `open` step has no target and gets `not-reached`
- [x] Dry run step 7: each step of the other pages, and `review.total`, `review.buy` and `review.confirmation`, get `not-reached`
- [x] With `--at`, print `startsIn` (whole seconds from now to the time) and `leadOk` (true when `startsIn` is 120 or more); a dry run never waits
- [x] The dry run passes when `signedIn` is `found` and each step target of `pages[0]` is `found`; else the status is `dry-run-failed` with reason `missing-target`, or `sign-in-needed` when only `signedIn` is not `found`
- [x] A terminal class from the driver (`stopped-by-human`, `phi-site`, `site-not-allowed`, `no-session`, `timeout`, `browser-error`) ends the dry run at once with that reason (`timeout` reads `browser-timeout`), and no later request is sent
- [x] The dry run records no proof and sends no alert and no desktop notice; its result has `alert: null` and `notice: null`
- [x] Print the result as one JSON object on stdout with the keys of `### Run output`; progress lines go to stderr with the prefix `snipe:`
- [x] Each URL in output is the origin plus the path; no output holds a query or a fragment
- [x] Exit codes: 0 for `dry-run-passed`; 3 for `dry-run-failed`; 1 for a refusal before any request; 2 for a held lock
- [ ] After the specs pass, ask the human to run check H1 of `## Test Plan` with the real extension; an agent never answers a question in the browser
- [x] Record under Agent Notes: the reply formats seen for `count` and `current`, whether they equal the fake, and the median time of one `count` call over 20 calls; put no personal data there
- [x] When a real reply format differs from the fake, stop, fix the fake and the parsers, and run the specs again before slice 4

#### Testing Criteria
##### Contracts
- [x] Contract: `run --dry-run` prints one JSON object on stdout with the keys `run`, `shop`, `item`, `mode`, `status`, `reason`, `page`, `step`, `steps`, `total`, `maxTotal`, `at`, `startsIn`, `leadOk`, `startedAt`, `firedAt`, `endedAt`, `alert` and `notice`
- [x] Contract: each `steps[]` item has `page`, `name`, `verb` and `result`, and `result` is `found`, `missing`, `ambiguous` or `not-reached`
- [x] Contract: over a dry run the fake records only the verbs `open`, `current`, `selection` and `count`; `buyPosts()` is 0 and the cart is empty
- [x] Contract: the driver refuses each of `eval`, `fetch`, `press`, `type`, `upload`, `call`, `snapshot`, `screenshot`, `network`, `storage`, `close`, `new`, `mousemove` and `localstorage-set` before any request
- [x] Contract: no argv that the driver builds holds `--trusted`, `--value-env`, `--value-stdin`, `--values`, `--session` or `--tab`
- [x] Contract: exit codes are 0 for passed, 3 for failed, 1 for a refusal and 2 for a held lock
- [x] A dry run on the fake shop with every target present gives `dry-run-passed`; the steps of `pages[0]` are `found` and all later steps are `not-reached`
- [x] A recipe whose first page has a wrong target gives `dry-run-failed` with reason `missing-target` and `missing` on that step
- [x] A target that matches 2 elements gives `ambiguous`
- [x] A signed-out fake shop gives `dry-run-failed` with reason `sign-in-needed`
- [x] A fake shop that sends `/item` to `/captcha` gives reason `challenge`, and the fake records no request after the challenge check
- [x] A fake shop whose page title is `Waiting room` gives reason `challenge`
- [x] A fake shop that sends `/item` to another origin gives reason `off-site`
- [x] `phi()` gives reason `phi-site`, and the fake records no `count` request
- [x] An origin in `pw.phi_sites` exits 1, and the fake records zero requests
- [x] `stop()` gives reason `stopped-by-human`, and the fake records no later request
- [x] `denySite()` gives reason `site-not-allowed`
- [x] A `connect` that throws gives reason `no-session`
- [x] `swallowNext("count")` gives reason `browser-timeout` after 5 s of fake time, and the fake receives a cancel frame
- [x] A `count` reply that `parseCount` cannot read gives reason `browser-error`
- [x] `--dry-run --at <10 minutes ahead>` prints `startsIn` near 600 and `leadOk` true, and the fake clock does not move by more than the request times
- [x] `--dry-run --at <60 seconds ahead>` prints `leadOk` false
- [x] Without `--ext` the command exits 1 with its message and the fake records zero requests
- [x] `--dry-run --stop-at-review` exits 1; a bad `--at`, a past `--at`, a bad `--max-total` and an `--item` on another origin each exit 1 with their message and zero requests
- [x] A run without `--dry-run` exits 1 with `Only --dry-run works in this build.`
- [x] A second run while the lock is held exits 2
- [x] An item URL with a query prints `item` with no query, and no stdout or stderr line holds the query text
- [x] After a dry run the state file holds no proof, the alert sender was not called, and `alert` and `notice` are `null`
- [x] lazy-graph.spec.ts passes with `snipe/driver.ts` in the list, and commands/snipe.ts does not reach playwright-core
- [x] pkg/skills-cli/__tests__/pw/ext.spec.ts passes with no change, and the diff of pkg/skills-cli/src/pw/ext.ts holds only the export
- [x] `parseCount` and `parseCurrent` read the sample replies that the fake copies from the extension
- [x] Fixtures, test names and test data follow `## Privacy Rules`

#### Acceptance Criteria
- [x] Given a saved recipe and a paired extension, when `dg snipe run <shop> --item <url> --ext --dry-run` runs, then it reports each step as `found`, `missing`, `ambiguous` or `not-reached` and changes nothing in the shop
- [x] Given a dry run, when it ends, then the cart is as it was, no order exists and no proof is recorded
- [x] Given a bot check page, a PHI site, a denied site or a Stop click, when a dry run meets it, then the run ends with that reason and sends no later request
- [ ] Given check H1, when the human runs it, then the real replies equal the fake, or the fake and the parsers are fixed before slice 4
- [x] `bun test` passes in pkg/skills-cli, `bun run lint` is clean, and `bun scripts/completion-trees.ts --check` passes

### Slice 4 — run-to-review

#### Engineering
- [x] Before any code, read `## Hard Limits`, `## Design`, `## Code Structure`, `## Limits From The Code`, `## Reuse`, `## Open Decisions`, `## Assumptions`, `## Test Plan` and `## Privacy Rules` in this plan, and the final code of slice 3
- [x] Write the Contracts tests of this slice first and see them fail
- [x] Remove the `Only --dry-run works in this build.` refusal; a run with `--stop-at-review`, or with no test flag and no `--max-total`, now acts
- [x] In this slice no code clicks `review.buy`; a run with `--max-total` and no test flag exits 1 with `Buying is not built yet. Use --stop-at-review.`; slice 6 removes that message
- [x] Prepare phase, in this order: the `pw.phi_sites` refusal, `open <item>`, the origin check, the PHI probe, the challenge check, the other-origin visits, the sign-in check
- [x] Other-origin visits: for each origin in `origins` other than the item origin, `open <origin>/` once, so the browser asks its site question now; then `open <item>` again
- [x] Sign-in check: `count <signedIn>`; 1 match means signed in
- [x] Not signed in and no `signIn` in the recipe: stop with reason `sign-in-needed`
- [x] Not signed in and a `signIn` in the recipe: when a step has `credential`, send `unmask --minutes 5` first; run the `signIn` steps; send `unmask --off`; `open <item>`; `count <signedIn>` again; no match stops with `sign-in-needed`
- [x] Send a `credential` step as `fill <target> --credential <name>`; the argv and the request hold the name only
- [x] Send `unmask --off` also when a `signIn` step fails after `unmask` was granted
- [x] An `unmask` that is denied or gets no answer stops with reason `sign-in-needed`
- [x] Page loop, for each page in order: wait for the target of its first step that has a target; then the `stopIf` check; then the origin check; then its steps
- [x] Target wait: `count <target>` every 100 ms until it gives 1 match, for at most 15 s
- [x] A target wait that ends with no match or with 2 or more: run the challenge check; a match stops with `challenge`; no match stops with `stuck`
- [x] `stopIf` check: one `count` for each entry, once on each page and once on the review page; 1 or more matches stops with reason `blocked` and the entry name in `step`
- [x] Origin check: `current`; an origin that is not in `origins` stops with `off-site`
- [x] Send-once rule: after the act call of a step (`click`, `fill`, `check` or `open`) is sent, only the classes `not-found`, `disabled` and `ambiguous` let the runner wait and send again, because the page function returned before it acted; they share the 15 s of the step
- [x] Any other failure class after a send stops the run with that reason, and that step is never sent again
- [x] Review: wait for `review.total.target` with the target wait rule; then the challenge check, the `stopIf` check and the origin check
- [x] Read the total: `count <review.total.target>` and take the label
- [x] Add pkg/skills-cli/src/snipe/total.ts with `parseTotal(label, { currency, decimal })`; it returns minor units as an integer, or `undefined`
- [x] `parseTotal`: the label must hold `currency`; a label that ends with the cut mark of the extension is unreadable; keep digits, `.` and `,`; with decimal `.` drop each `,`; with decimal `,` drop each `.` and change `,` to `.`; the rest must match `^\d+(\.\d{1,2})?$`; use no float math
- [x] Probe the buy target with `count <review.buy>`; never click it in this slice
- [x] Checkout fills from the credential store (human, 2026-12-20: "Profile, not card"): a page step `fill` may take `credential` when its step name is one of `name`, `address`, `address2`, `city`, `region`, `postal`, `country`, `phone` or `email`; the run sends `unmask` before the first credential fill of the run and `unmask --off` after the last one, as for `signIn`; a `credential` on any other page step still fails with the slice 2 message
- [x] A card number, expiry or CVV never comes from the store: a `fill` with `credential` whose name or target matches the card part of the secret pattern (`card|cvv|cvc|security.?code|expir`) fails with `recipe.<path> fills a card field. dg snipe never fills a card; keep the card saved in the shop.`
- [x] A timed run sends the `unmask` of a recipe with credential steps in the second prepare phase, 120 s before the time, with `--minutes 5`, so the human answers the browser question before the drop and not at it; a denied or unanswered `unmask` stops with `sign-in-needed` before the time and alerts the human
- [x] Contracts: a profile credential fill sends `fill <target> --credential <name>` and no value; a card credential fill fails at `recipe save`; no argv, stdout, stderr, alert or state file holds a stored profile value
- [x] Recipe key `review.ready` (human, 2026-12-20: "make sure we fully login and the payment info and everything passes"): 1 to 6 named check targets that each must count 1 or more on the review page, for example the saved payment method ("ending in"), the name and shipping address, and the shipping method; the recipe holds a target only, never the name or the address text; a target fails the recipe secret and bot-check rules as other targets do
- [x] Recipe key `review.quantity`: a check target that counts exactly 1 when the cart holds one unit of one item; 0 or 2 or more ends `at-review` with reason `quantity-not-one`
- [x] On the review page, before the total is read: a `review.ready` target that counts 0 ends `at-review` with reason `checkout-not-ready` and names the target (`payment`, `shipping` or the name in the recipe); the alert says which one, so the human can fix it in the open tab
- [ ] `--stop-at-review` and `--dry-run` on the review page also report each `review.ready` and `review.quantity` result, so a practice run proves them
- [x] Contracts: the fake shop gets `--no-payment` and `--qty 2`; each ends `at-review` with its reason and sends no buy click; a recipe with no `review.ready` still saves, and `dg snipe recipe save` prints `no review.ready: payment and shipping are not checked`
- [x] End states on the review page: an unreadable total gives `at-review` with reason `total-unreadable`; else `--stop-at-review` gives `at-review` with reason `stop-at-review`; else a run with no `--max-total` gives `at-review` with reason `no-max-total`
- [x] Proof: when a run ends `at-review` with a readable total and exactly 1 match for `review.buy`, write `state.proofs[shop] = { hash, provenAt, run }`; any other end writes no proof (see OPEN-5)
- [x] The run never sends `close`, and it leaves the tab on the page where it ended
- [x] Add pkg/common/src/node/notice.ts with `sendDesktopNotice({ title, body }, seams)`, which returns `sent`, `failed` or `off`; model the seams `platform`, `wsl`, `which` and `run` on `ClipboardSeams` in pkg/common/src/node/clipboard.ts; export it from pkg/common/src/node/index.ts (see `### Alerts`)
- [x] Tool pick: `darwin` uses `osascript`; `win32`, and `linux` under WSL (`isWSL`), use `powershell.exe`; other `linux` uses `notify-send`; another platform, or a tool that `which` does not find, gives `off` and starts no process
- [x] `notify-send` gets the argv `["--app-name=dg", "--", <title>, <body>]`
- [x] `osascript` gets one fixed script constant, then the title and the body as two run arguments; the text is never part of the script text
- [x] `powershell.exe` gets `-NoProfile`, `-NonInteractive`, `-Command` and one fixed script constant as the last argument; the title and the body go in on stdin as one line, the base64 of the UTF-8 JSON with the keys `title` and `body`; the text is never in the argv or in the script text (see A-14)
- [x] Start each tool with an argument array through `runCapture` with `timeoutMs: 10_000`; use no shell and build no command string
- [x] `sendDesktopNotice` never throws: exit 0 gives `sent`; another exit, a timeout or a start error gives `failed`
- [x] Add pkg/common/__tests__/notice.spec.ts in the form of pkg/common/__tests__/clipboard.spec.ts, with a fake `run` and a fake `which`; no spec starts a real tool
- [x] Add pkg/skills-cli/src/snipe/alert.ts with `sendAlert(text, deps)`; one call sends the same text on the phone channel and the desktop channel at the same time and returns `{ alert, notice }` (see OPEN-3)
- [x] Phone channel: the target is `plugins.snipe.settings.alert_to` from `readDgToml`; start `programCommand("dg-agent", ["phone", "text", <target>, "-"])` with the text on stdin and a 20 s limit
- [x] `alert_to` must be a phone target: `+<handle>`, `+<handle>/<ext>` or `#<group>`, where each name matches `^[a-z0-9][a-z0-9-]{0,31}$`; another value fails at load with `plugins.snipe.settings.alert_to must be a phone target such as +<handle>.`
- [x] Phone result `alert`: exit 0 gives `sent`; another exit, a timeout or a start error gives `failed`; no `alert_to` gives `off`
- [x] Desktop channel: call `sendDesktopNotice` with the title `dg snipe` and the alert text as the body; its result is `notice`
- [x] Make one `sendAlert` call when a run that is not a dry run ends with status `stopped` or `at-review`: at most one phone text and one desktop notice
- [x] Alert text: `snipe <shop>: <status> (<reason>)`, plus ` total <amount>` when a total was read, plus ` The page is open in your browser.` for `at-review`; at most 300 characters; no URL
- [x] A failed alert or notice never changes the status or the exit code; the JSON shows `alert: "failed"` or `notice: "failed"`; stderr says `snipe: the alert was not sent` for the phone and `snipe: the desktop notice was not sent` for the notice; `off` prints no line
- [x] Add `anyToolCheck("tool-notice", ...)` for `notify-send`, `osascript` and `powershell.exe` to `snipeChecks`, with `required: false` and the reason `no desktop notice tool is available, so a run sends only the phone alert`, as pkg/skills-cli/src/format/doctor.ts does for the clipboard
- [x] Result JSON in this slice: `steps[].result` is `done`, `failed` or `not-reached`; `page` and `step` name where the run ended; `total` is the amount as text such as `123.45`; `run` is a new UUID
- [x] Exit codes: 0 for `at-review`; 3 for `stopped`
- [x] Add to the fake shop a sign-in page with a password field, and a fixture constant for the fake stored password that only the fake holds
- [ ] After the specs pass, ask the human to run check H2 of `## Test Plan` with the real extension
- [ ] Record under Agent Notes the times of H2 from the first step to the review page, and whether the real total label was read; put no personal data there
- [x] Prove with a spec that the CLI redaction in `runExt` keeps a total label such as `$1,234.50` and an order number label unchanged; when it masks one, stop and report it before slice 6

#### Testing Criteria
##### Contracts
- [x] Contract: a `--stop-at-review` run on the fake shop ends `at-review` with reason `stop-at-review` and `total` `123.45`; the cart holds 1 item, the fake URL is `/review` and `buyPosts()` is 0
- [x] Contract: over every scenario of this slice, no `click` request holds the `review.buy` target
- [x] Contract: over every scenario of this slice, the recorded verbs are in the set `open`, `reload`, `current`, `selection`, `count`, `click`, `fill`, `check` and `unmask`
- [x] Contract: a credential sign-in sends a `fill` request with `credential` and no `value`; no argv, stdout, stderr, alert text or state file holds the fake stored password
- [x] Contract: the alert text for `at-review` is `snipe <shop>: at-review (stop-at-review) total 123.45 The page is open in your browser.`, and no alert text holds a URL
- [x] Contract: on `linux` with no WSL the fake `run` gets `notify-send` with the argv `["--app-name=dg", "--", "dg snipe", <body>]`, and a body that starts with `-` is still the last argument after `--`
- [x] Contract: on `darwin` the `osascript` argv ends with the title and the body, and the script argument is the same constant for two different bodies
- [x] Contract: on WSL and on `win32` the `powershell.exe` argv is the same for two different bodies, no argv element holds the title or the body, and the stdin line decodes to the title and the body
- [x] Contract: a body that holds `'`, `"`, `$(`, a backtick, `;` and a line break reaches each tool unchanged, as one argument or inside the stdin JSON
- [x] Contract: `sendDesktopNotice` never throws: a tool that exits 1 and a `run` that rejects each give `failed`
- [x] Contract: the result of a run that is not a dry run has the keys `alert` and `notice`, each with `sent`, `failed` or `off`
- [x] Contract: exit codes are 0 for `at-review` and 3 for `stopped`
- [x] After a `--stop-at-review` pass, `recipe show <shop>` prints `proven: true`
- [x] A run with no test flag and no `--max-total` ends `at-review` with reason `no-max-total` and also records the proof
- [x] A run with `--max-total` and no test flag exits 1 with `Buying is not built yet. Use --stop-at-review.` and zero requests
- [x] A captcha on the cart page stops with `challenge`; an alert is sent; the last recorded request is a `count` or a `current`
- [x] A page title `Waiting room` on the way to checkout stops with `challenge`
- [x] A redirect to another origin stops with `off-site`
- [x] A `stopIf` match stops with `blocked` and the entry name in `step`
- [x] A missing target stops with `stuck` after 15 s of fake time
- [x] `swallowNext("click")` on Add to cart stops with `browser-timeout`, and the fake recorded exactly one `click` for that target
- [x] Two `disabled` replies and then `ok` on Add to cart give 1 item in the cart and 3 `click` requests
- [x] `stop()` in the middle of the page loop stops with `stopped-by-human`, and the fake records no later request
- [x] `denySite()` stops with `site-not-allowed`; `phi()` stops with `phi-site` before any `count`; a `connect` that throws stops with `no-session`
- [x] Signed out with no `signIn` stops with `sign-in-needed`
- [x] A denied `unmask` stops with `sign-in-needed` and sends no `fill`
- [x] A `signIn` step that fails after the grant is followed by one `unmask --off` request
- [x] A recipe with two origins makes one `open` of the second origin in the prepare phase
- [x] `parseTotal`: `$123.45` gives 12345; `$1,234.50` gives 123450; `1.234,50 €` with decimal `,` gives 123450; `¥12,000` gives 1200000
- [x] `parseTotal` gives `undefined` for `Total`, for `$12.00 $10.00`, for `$123.456`, for a label with the cut mark and for a label without the currency
- [x] An unreadable total ends `at-review` with reason `total-unreadable` and records no proof
- [x] A `review.buy` target with no match ends `at-review` and records no proof
- [x] With no `alert_to` the result has `alert: "off"`; with a phone command that exits 1 it has `alert: "failed"` and the status does not change
- [x] An `alert_to` of `bad value` exits 1 at load with its message
- [x] With no tool found, `sendDesktopNotice` returns `off` and the fake `run` has zero calls; the platform `freebsd` also gives `off`
- [x] A run that ends `at-review` calls the notice sender one time with the title `dg snipe` and the same text as the phone alert
- [x] With a notice sender that returns `failed` or `off`, the result has that value in `notice`, and the status and the exit code do not change
- [x] `dg doctor snipe --json` lists the check `tool-notice`, and a machine with no notice tool gets a warning, not a failure
- [x] The run sends no `close` request in any scenario
- [x] The redaction spec keeps `$1,234.50` and an order number label unchanged through `runExt`
- [x] Each scenario with a status `stopped` has a matching alert call, and each dry run has none
- [x] Fixtures, test names and test data follow `## Privacy Rules`

#### Acceptance Criteria
- [x] Given a saved recipe and a normal item, when `dg snipe run <shop> --item <url> --ext --stop-at-review` runs, then the item is in the cart, the review page is open, the total is printed and no buy click was sent
- [x] Given that run passed, when `dg snipe recipe show <shop>` runs, then it prints `proven: true`
- [x] Given a bot check, a queue, an off-site page or a missing step, when a run meets it, then the run stops, sends one alert and sends no later act request
- [x] Given a run that stops or reaches the review page, when a notice tool exists on the machine, then the human gets one desktop notice with the same text as the phone alert
- [x] Given a machine with no notice tool, when a run ends, then the result has `notice: "off"` and the run does not fail
- [x] `bun test` passes in pkg/common
- [x] Given a recipe with a credential sign-in, when the human approves the browser question, then the password is filled and no output, argv, alert or file holds it
- [ ] Given check H2, when the human runs it, then the run ends `at-review` in the real browser with the right total
- [x] `bun test` passes in pkg/skills-cli and `bun run lint` is clean

### Slice 5 — timed-drop

#### Engineering
- [x] Before any code, read `## Hard Limits`, `## Design`, `## Code Structure`, `## Limits From The Code`, `## Open Decisions`, `## Assumptions`, `## Test Plan` and `## Privacy Rules` in this plan, and the final code of slice 4
- [x] Write the Contracts tests of this slice first and see them fail
- [x] `--at` now makes a run that is not a dry run wait; without `--at` a run acts at once, as in slice 4
- [x] Refuse `--at` more than 23 hours after now with `--at is more than 23 hours away. Start the run later.` (see L6)
- [x] A timed run that is not a dry run needs an alert target: with no `alert_to`, exit 1 with `Set plugins.snipe.settings.alert_to before a timed run.` and make no request (see OPEN-3)
- [x] Phase order of a timed run: prepare now; send the armed alert; wait until 120 s before the time; prepare again when the first prepare ended more than 120 s before the time; wait until the time; watch; then the page loop of slice 4
- [x] `--find <name>` (human, 2026-12-20, answer "Both"): `--item` may be a list page of the same origin (new arrivals, a collection or a search page). The watch reloads that page on the same schedule and jitter until `count getByRole('link', { name: '<name>' })` is 1 or more, clicks the first match, checks that the new page is on the same origin, and then runs the item steps. Without `--find`, `--item` is the item page, as before
- [x] `--find` must match `^[A-Za-z0-9 .'-]{2,80}$`, else `--find takes 2 to 80 letters, digits, spaces, dots, apostrophes or hyphens.`; an apostrophe is escaped in the target string, so no name can leave the quotes
- [x] With `--find`, the prepare phase opens the list page and checks the sign-in there; a dry run with `--find` counts the link target one time and reports `found` or `not-found`, and sends no click
- [x] Contracts: the fake shop gets `--list` (a list page whose item link shows at the release time); a timed run with `--find` reloads the list, clicks the link one time and reaches the review page; a name that never shows ends `not-released` after the last reload, with no click; a link to another origin stops with `origin-changed`
- [x] Armed alert text: `snipe <shop>: armed for <the --at text>`, sent with one `sendAlert` call on both channels; when the phone result `alert` is not `sent`, stop with reason `alert-failed` before the wait; the `notice` result never stops a run
- [x] Add pkg/skills-cli/src/snipe/clock.ts with `sleepUntil(instant, deps)`: sleep in chunks of at most 1000 ms while more than 2 s remain, then in chunks of 5 ms; read `deps.now()` after each chunk; return at the first read that is at or after the instant
- [x] Send no request between the end of a prepare phase and the time
- [x] The second prepare phase does not depend on the tab of the first one: after a wait of more than 60 minutes the extension has closed the tab group, and `open <item>` then makes a new tab (see L13)
- [x] When the wait ends more than 120 s after the time, for example after the computer slept, stop with reason `not-released` and send no watch request
- [x] Watch, on the first step of `pages[0]` that has a target: at the time, send `reload` when `drop.reload` is true, with no jitter; then send `count <target>` every 250 ms; on 1 match send the step under the send-once rule
- [x] In the watch the classes `not-found`, `disabled` and `ambiguous` return to the loop until the window ends
- [x] While the target is not ready and `drop.reload` is true, send `reload` again when the gap since the last reload has passed; draw the gap one time after each reload as `RELOAD_GAP_MS + (2 * deps.random() - 1) * RELOAD_JITTER_MS`, which is 4 s to 6 s; send at most 25 reloads in a run
- [x] After the 25th reload send no more `reload`; go on with `count <target>` every 250 ms until the window ends
- [x] Add `random: () => number` to the deps of `runRecipe`, with `Math.random` as the default; run.ts calls `Math.random` in no other place
- [x] The jitter only spreads the load on the shop; it changes no stop rule, and no code or text uses it to pass or hide from a bot check (see HL-1)
- [x] After each `reload`, send `current`; run the full challenge check and the origin check; a match stops with `challenge` or `off-site`
- [x] The watch ends with reason `not-released` 120 s after the time
- [x] With `drop.reload` false the watch sends no `reload`
- [x] `firedAt` in the result is the time of the first watch request
- [x] Keep the values in one place in run.ts: `LEAD_MS = 120_000`, `WATCH_POLL_MS = 250`, `RELOAD_GAP_MS = 5_000`, `RELOAD_JITTER_MS = 1_000`, `MAX_RELOADS = 25` and `WATCH_WINDOW_MS = 120_000` (see OPEN-7)
- [x] Progress lines on stderr: `snipe: armed`, `snipe: waiting until <time>`, `snipe: preparing`, `snipe: watching` and `snipe: page <name>`
- [x] A dry run with `--at` still never waits and sends no alert and no notice
- [x] Add `--release-in` handling to the fake shop state so the item page shows a disabled button, then the live button at `releaseAt`

#### Testing Criteria
##### Contracts
- [x] Contract: with `--at` 10 minutes ahead on the fake clock, the first watch request has a recorded time at or after the time and less than 5 ms after it, for `random` fixed at 0, at 0.5 and at 0.999
- [x] Contract: the fake records zero requests between the end of the last prepare phase and the time
- [x] Contract: no gap between two `reload` requests is under 4000 ms for `random` fixed at 0, at 0.5 and at 0.999, and a run sends at most 25 `reload` requests
- [x] Contract: the first `reload` has the recorded time of the first watch request for each of these `random` values, so it has no jitter
- [x] Contract: with `random` fixed at 0 the second `reload` comes 4000 ms to 4500 ms after the first; with 0.5 it comes 5000 ms to 5500 ms after; with 0.999 it comes 5998 ms to 6500 ms after
- [x] Contract: the result of a timed run has `at`, `firedAt` and `endedAt`, and `firedAt` is at or after `at`
- [x] An item that is released 1.2 s after the time: the Add to cart `click` has a recorded time from 1.2 s to 1.5 s after the time, and the run ends `at-review`
- [x] A button that is disabled until 2 s after the time gives `disabled` replies and then exactly 1 item in the cart
- [x] An item that is never released stops with `not-released` 120 s after the time; an alert is sent
- [x] With `random` fixed at 0 and an item that is never released, the run sends exactly 25 `reload` requests, sends `count` requests after the last one, and stops with `not-released` 120 s after the time
- [x] Each timed spec gives its own `random`; a spec with a `random` that throws passes when `drop.reload` is false
- [x] A sold out item stops with `not-released`
- [x] With `drop.reload` false the run sends zero `reload` requests
- [x] A page with the title `429 Too Many Requests` after a reload stops with `challenge`, and no later `reload` is sent
- [x] A redirect to another origin after a reload stops with `off-site`
- [x] A start 10 minutes ahead runs the prepare phase twice; a start 60 s ahead runs it once
- [x] An armed alert whose phone result is `failed` stops with `alert-failed`; the fake clock did not reach the time and no watch request was sent
- [x] An armed alert with the phone result `sent` and the notice result `failed` or `off` does not stop the run
- [x] With no `alert_to` and a notice sender that would return `sent`, `--at` still exits 1 with its message, zero requests and zero notice calls
- [x] `--at` with no `alert_to` exits 1 with its message and zero requests
- [x] `--at` 24 hours ahead exits 1 with its message
- [x] A fake clock that jumps to 121 s after the time during the wait stops with `not-released` and zero watch requests
- [x] `stop()` during the watch stops with `stopped-by-human` and no later request
- [x] `--dry-run --at <10 minutes ahead>` returns with no wait, no alert and no notice
- [x] A sign-in that the second prepare phase finds lost, with no `signIn` in the recipe, stops with `sign-in-needed` before the time
- [x] `sleepUntil` returns at the first `now()` that is at or after the instant, for an instant 3 hours ahead and for one 1 ms ahead
- [x] Fixtures, test names and test data follow `## Privacy Rules`

#### Acceptance Criteria
- [x] Given `--at <time>` and an item that goes on sale at that time, when `dg snipe run` runs with `--stop-at-review`, then no watch request is sent before the time and the run ends on the review page
- [x] Given an item that does not go on sale, when 120 s pass after the time, then the run stops with `not-released`, sends one alert and sent at most 25 reloads
- [x] Given a rate limit page or a queue after a reload, when the run sees it, then it stops and sends no later reload
- [x] Given no alert target, when a timed run starts, then it is refused before any request
- [x] `bun test` passes in pkg/skills-cli and `bun run lint` is clean

### Slice 6 — buy-under-limit

#### Engineering
- [x] Before any code, read `## Hard Limits`, `## Design`, `## Code Structure`, `## Limits From The Code`, `## Open Decisions`, `## Assumptions`, `## Test Plan` and `## Privacy Rules` in this plan, and the final code of slices 4 and 5
- [x] Write the Contracts tests of this slice first and see them fail
- [x] Remove the `Buying is not built yet. Use --stop-at-review.` refusal
- [x] Buy mode is a run with `--max-total` and with neither `--dry-run` nor `--stop-at-review`
- [x] Before any request, buy mode needs a proven recipe: `state.proofs[shop].hash` equals the recipe hash; else exit 1 with `The <shop> recipe is not proven. Run dg snipe run <shop> --item <url> --ext --stop-at-review on a normal item first.`
- [x] Order key: the shop, plus the origin and the path of the item URL
- [x] Before any request, buy mode reads `state.orders`: an entry with this key and the state `buy-sent`, `bought` or `unknown` refuses the run with exit 1 and `An order record exists for this item (<state>, <date>). Check your orders in the shop. Pass --allow-repeat only when you want one more.`
- [x] Register `--allow-repeat` on `run`; it skips that one check and no other check; regenerate tree.json and run its `--check` (see OPEN-6)
- [x] Decision order on the review page in buy mode: the challenge check; the `stopIf` check; the origin check; `count <review.confirmation>`, where 1 or more matches stops with `already-ordered`; an unreadable total gives `at-review` with `total-unreadable`; a total above the limit gives `at-review` with `over-max-total`; a `count <review.buy>` that is not exactly 1 stops with `stuck`; else buy
- [x] Compare the total and `--max-total` as integers in minor units; an equal total passes
- [x] Buy step 1: inside `withFileLock`, add `{ key, run, state: "buy-sent", at }` to `state.orders` and write the file; when the write fails, stop with reason `state-error` and send no click
- [x] Buy step 2: send `click <review.buy>` exactly once; one function holds the call, and a module-level flag makes a second call in one process throw
- [x] Buy step 3: the class `not-found`, `disabled` or `ambiguous` on that click means the page did not act: set the entry to `not-sent`, stop with reason `buy-not-ready`, and never send the click again in this run
- [x] Buy step 4: any other failure class on that click sets the entry to `unknown` and ends the run with the status `unknown` and the reason `buy-reply-lost`
- [x] Buy step 5: after an `ok` reply, send `count <review.confirmation>` every 500 ms for at most 30 s; 1 or more matches sets the entry to `bought` and ends with the status `bought`
- [x] Buy step 6: with no confirmation in 30 s, or with any failure during that wait, set the entry to `unknown` and end with the status `unknown` and the reason `no-confirmation`
- [x] After the buy click is sent, the run sends only `count` and `current` requests
- [x] Keep the last 200 entries of `state.orders`
- [x] Alert for `bought`: `snipe <shop>: bought, total <amount>`
- [x] Alert for `unknown`: `snipe <shop>: the buy click was sent and no confirmation was seen. Check your orders in the shop. Do not run again before you check.`
- [x] Exit codes: 0 for `bought`; 4 for `unknown`
- [x] Only the flags set `--max-total` and `--allow-repeat`: no setting, no environment variable and no recipe key turns on a buy, raises a limit or allows a repeat
- [x] With `--stop-at-review` or `--dry-run`, a given `--max-total` is printed and never leads to a buy
- [x] Add `--no-confirmation` to scripts/snipe-fake-shop.ts: the shop takes the order and shows no confirmation page, for check H3
- [ ] After the specs pass, ask the human to run check H3 of `## Test Plan` with the real extension against the served fake shop
- [ ] Record under Agent Notes the result of H3: the status, the number of orders that the fake shop counted, and the time from the review page to the buy click; put no personal data there
- [x] No agent runs a `dg snipe run` against a real shop during the build; check H4 belongs to the human

#### Testing Criteria
##### Contracts
- [x] Contract: in every scenario of every snipe spec, one run makes `buyPosts()` rise by 0 or by 1, never by 2
- [x] Contract: `buyPosts()` rises only in a scenario with `--max-total`, a proven recipe, a readable total at or under the limit, and no order record or `--allow-repeat`
- [x] Contract: when the fake receives the buy `click`, the state file already holds the `buy-sent` entry for the item
- [x] Contract: `swallowNext("click")` on the buy target ends with the status `unknown`, exit 4, one `click` request on the buy target and an entry in the state `unknown`
- [x] Contract: after the buy click request, the fake records only `count` and `current` requests
- [x] Contract: exit codes are 0 for `bought` and 4 for `unknown`
- [x] A total of `123.45` with `--max-total 123.45` ends `bought` with `buyPosts()` 1
- [x] A total of `123.45` with `--max-total 123.44` ends `at-review` with reason `over-max-total` and no buy `click`
- [x] A run with no `--max-total` ends `at-review` with reason `no-max-total` and no buy `click`
- [x] A recipe that is not proven exits 1 with its message and zero requests
- [x] A recipe that changed after its proof exits 1 with the not proven message
- [x] `--stop-at-review --max-total 999` ends `at-review` with reason `stop-at-review` and no buy `click`
- [x] `--dry-run --max-total 999` is a dry run and sends no act request
- [x] A second buy run for the same item after `bought` exits 1 with the order record message and zero requests
- [x] A second buy run after `unknown` exits 1 with the order record message and zero requests
- [x] A state file with a `buy-sent` entry and no later state (a crash after the write) refuses the next buy run
- [x] With `--allow-repeat` the second run goes on and makes its own single buy click
- [x] A confirmation target that is already on the page before the click stops with `already-ordered` and no buy `click`
- [x] A captcha on the review page stops with `challenge` and no buy `click`
- [x] A captcha after the buy click ends `unknown` with reason `challenge-after-buy`, one alert, and exactly 1 buy `click`
- [x] A `/checkpoint` path, a `[data-sitekey]` element and a `.cf-turnstile` element each stop with `challenge` on the cart page, with no later act request
- [x] A `stopIf` match on the review page stops with `blocked` and no buy `click`
- [x] An unreadable total ends `at-review` with `total-unreadable` and no buy `click`
- [x] A disabled buy button stops with `buy-not-ready`; the entry is `not-sent`; one `click` request was sent; a later buy run is not refused by the order check
- [x] A confirmation that never shows ends `unknown` with `no-confirmation` after 30 s of fake time
- [x] `stop()` right after the buy click ends `unknown`, and no second buy `click` is sent
- [x] A state file that cannot be written stops with `state-error` and no buy `click`
- [x] A timed buy run with a release at the time ends `bought` with `buyPosts()` 1
- [x] The alert texts for `bought` and `unknown` equal the texts in Engineering
- [x] Each of the `bought` and `unknown` alerts reaches the phone sender and the notice sender one time
- [x] With 201 entries the state file keeps 200
- [x] An environment variable named `DG_SNIPE_MAX_TOTAL` and a recipe key `maxTotal` change nothing: the first is ignored and the second fails the recipe check
- [x] The buy function throws on a second call in one process
- [x] Fixtures, test names and test data follow `## Privacy Rules`

#### Acceptance Criteria
- [x] Given a proven recipe, `--max-total` and a total at or under it, when `dg snipe run` reaches the review page, then it clicks buy one time and reports `bought` after the confirmation shows
- [x] Given no `--max-total`, or a total above it, when the run reaches the review page, then it stops there, sends no buy click and alerts the human
- [x] Given a recipe with no proof for its current version, when a buy run starts, then it is refused before any request
- [x] Given a buy click whose reply is lost or whose confirmation does not show, when the run ends, then the status is `unknown`, the human is alerted, and no run clicks buy again for that item without `--allow-repeat`
- [x] Given `--stop-at-review` with any `--max-total`, when the run ends, then no buy click was sent
- [ ] Given check H3, when the human runs it, then the fake shop counted exactly 1 order
- [x] `bun test` passes in pkg/skills-cli and `bun run lint` is clean

### Slice 7 — snipe-skill-docs

#### Engineering
- [x] Before any text, read `## Hard Limits`, `## Design`, `## Limits From The Code`, `## Open Decisions`, `## Token Budget Impact` and `## Privacy Rules` in this plan, and the final code of slices 2 to 6
- [x] Write plugins/dg/skills/snipe/SKILL.md with the frontmatter keys `name: snipe`, `description` and `allowed-tools: Bash(dg snipe:*)`; never write `Bash(dg:*)` there, because it also covers `dg pw-code` (see OPEN-10)
- [x] Description: `Buy an item at a timed drop in your real browser from a saved shop recipe, under a price limit: /dg:snipe <shop> --item <url> [--at <time>] [--max-total <amount>].`
- [x] Generate the First run block with `bun scripts/skill-bootstrap-block.ts --write`; its probe is `dg snipe --help`
- [x] Doctor line: `If a step fails, run dg doctor snipe pw.`; add another item only when it is a key of the doctor registry
- [x] Usage lines: `/dg:snipe <shop> --item <url> [--at <time>] [--max-total <amount>] [--dry-run|--stop-at-review] [--allow-repeat]` and `/dg:snipe record <shop>`
- [x] Flags table with the header `| Flag | Short | Effect | Default |` and one row for each of `--item`, `--at`, `--max-total`, `--dry-run`, `--stop-at-review` and `--allow-repeat`
- [x] SKILL.md says that this skill always drives the real browser and that every `dg snipe run` call carries `--ext`
- [x] SKILL.md states that the allow rule of this skill covers only `dg snipe`; `dg bg run`, `dg pw` and `dg credentials` are under their own allow rules, which this skill does not name, and `dg pw-code` is never used
- [x] SKILL.md section Record: point to references/recipe.md; the human does each action in the page, and the agent only reads with `dg pw --ext snapshot`, `count` and `current`
- [x] SKILL.md section Test drive: run `--dry-run`, then `--stop-at-review` on a normal item; only the second proves the recipe; a changed recipe needs it again
- [x] SKILL.md section Test drive: after the `--stop-at-review` run, show the printed `total` and ask the human to confirm that it equals the order total on the review page; when it differs, repair the total target before any buy run
- [x] SKILL.md section Run: start an untimed run in the foreground; start a timed run with `dg bg run` so the wait does not hold the agent turn; read the result JSON and relay `status` and `reason` word for word
- [x] SKILL.md gate: pass `--max-total` only with an amount that the human gave in this conversation for this run; never choose, round up or raise it
- [x] SKILL.md gate: pass `--allow-repeat` only when the human asked in this conversation for one more order of that item
- [x] SKILL.md gate: after `bought` or `unknown`, never start a run for that item again; tell the human to check the orders in the shop
- [x] SKILL.md gate: after a stop, relay the reason; start one new run only when the human says so; never retry in a loop
- [x] SKILL.md gate: never answer a bot check, a queue or a rate limit page, and never use `--trusted`, `eval`, `fetch` or `dg pw-code` to get past a stop
- [x] SKILL.md gate: never type, read or store a password, a card number or a code, and never put one in a recipe, a file or a command
- [x] SKILL.md gate: change a recipe only with `dg snipe recipe save`; never edit the recipe store or the state file
- [x] SKILL.md states the tab facts: the page stays open while the dg session lives and for 60 minutes after the last activity in the tab group; a tab that the human handed over from the extension popup stays open after that (see OPEN-9)
- [x] SKILL.md states the long wait fact: in a timed run that starts more than 60 minutes before the time, the tab group closes during the wait and the run opens a new tab 120 s before the time; a handed-over tab is then no longer the tab of the run (see L13)
- [x] Write references/recipe.md: the recipe format with one example for `shop.example.test`, the record steps, the rule to use a CSS selector or a `getBy` locator and never a snapshot ref, and the repair steps
- [x] references/recipe.md: test each target with `dg pw --ext count <target>` and keep it only when it matches 1 element
- [x] references/recipe.md: the total target must be the final total with tax and shipping, and its text must be the amount, because the runner reads the element label
- [x] references/recipe.md: the control that places the order goes only in `review.buy`, never in `pages`; a step in `pages` that places an order would buy in a `--stop-at-review` run and with no limit
- [x] references/recipe.md: the first target of `pages[0]` must match only the live control, not the control before the release; `click` refuses only a real `disabled` property, so a button that only looks off takes the one send and the run ends `stuck`
- [x] references/recipe.md: to check that, run `--dry-run` on the drop item before the release; the first step of `pages[0]` must be `missing` there, not `found`
- [x] references/recipe.md: store a sign-in password only by the human, with `dg credentials set pw/<site>/<name>` at a terminal; the recipe holds the name
- [x] references/recipe.md: save the draft at the path that `dg stash -u snipe .json` prints, then run `dg snipe recipe save <file>`
- [x] references/recipe.md: repair: on `stuck`, `missing` or `ambiguous`, read the page with `snapshot`, propose one new target, test it with `count`, save, then run `--stop-at-review` again
- [x] Write references/run.md: the flag to CLI mapping, the status and reason table of `### Run output`, the exit codes, the alert texts, the two alert channels with the result keys `alert` and `notice`, the setting `plugins.snipe.settings.alert_to`, and the questions the browser can ask in the prepare phase
- [x] Keep these byte ceilings: SKILL.md at most 7000 bytes, references/recipe.md at most 5000 bytes, references/run.md at most 5000 bytes
- [x] Add the three skill files to pkg/common/__tests__/installed-skill-files.ts in sort order, after the `sniff` files and before the `spec` files
- [x] Add pkg/skills-test/__tests__/snipe-skill.spec.ts in the form of clockout-skill.spec.ts
- [x] Add a `snipe` group to pkg/skills-test/__tests__/skill-index-docs.spec.ts, and add the rows to README.md, docs/install.md and plugins/dg/skills/README.md
- [x] Add `skillFilesCheck(["snipe"])` as the first check of `snipeChecks` in pkg/skills-cli/src/snipe/doctor.ts
- [x] docs/DEVELOPER.md: a `dg snipe` section with the verbs, the flags, the recipe format, the status table, the state file, the fake shop script and the notice helper with its three tools
- [x] docs/config.md: a row for `plugins.snipe.settings.alert_to`
- [x] docs/install.md: in the row for `snipe`, say that it needs the extension and that a desktop notice needs `notify-send` on Linux, `osascript` on macOS or `powershell.exe` on WSL and Windows; with none of them a run sends only the phone alert
- [x] Write docs/runbooks/snipe.md with /dg:runbook: purpose, setup (extension, phone target, desktop notice tool, allow rule, credential), record, test drive, run, each stop reason with its fix, what to do after `unknown`, roll back, and FAQ; update docs/runbooks/INDEX.md
- [x] Runbook: quote each error message exactly as the code prints it
- [ ] Run `bun run scripts/skill-tokens.ts`, set `descriptions` in scripts/skill-token-budgets.json to the measured value, and put `Budget-Increase: skill-token-budgets:descriptions <old> -> <measured> because the snipe skill is new` in the build PR body
- [x] Set the ADR of slice 1 to `Status: Accepted`, bring its text in line with the code and with each answered Open Decision, then run `dg adr index` and `dg adr lint --changed`
- [x] Every skill file and doc uses placeholders such as `<shop>`, `<url>`, `<amount>`, `+<handle>` and `shop.example.test`

#### Testing Criteria
##### Contracts
- [x] Contract: SKILL.md names every `dg snipe` subcommand and every `run` flag that pkg/skills-cli/src/completion/tree.json holds, and no other
- [x] Contract: references/run.md holds every status and every reason that the code can print, each in backticks, and no other
- [x] Contract: each message that docs/runbooks/snipe.md quotes equals a string in pkg/skills-cli/src/snipe
- [x] The frontmatter test passes: the description has 20 to 200 characters, and the `allowed-tools` line is exactly `allowed-tools: Bash(dg snipe:*)`
- [x] No skill file holds `Bash(dg:*)` or an allow rule for `dg pw-code`
- [x] SKILL.md holds the sentence that the allow rule covers only `dg snipe`
- [x] skill-flags.spec.ts passes: each flag of the Usage line is in the Flags table
- [x] skill-bootstrap-block.spec.ts and skill-cli-invocation.spec.ts pass
- [x] skill-flat-names.spec.ts passes: each `dg <word>` in the skill files resolves
- [x] SKILL.md holds the sentence that `--max-total` comes only from an amount that the human gave for this run
- [x] SKILL.md holds the sentence that `--allow-repeat` is used only when the human asked for one more order
- [x] SKILL.md holds the sentence that no run starts again for an item after `bought` or `unknown`
- [x] SKILL.md holds the rule against `--trusted`, `eval`, `fetch` and `dg pw-code` after a stop
- [x] SKILL.md holds the rule that only `--stop-at-review` proves a recipe
- [x] SKILL.md holds the step that asks the human to compare the printed total with the review page
- [x] SKILL.md holds `--ext` on every `dg snipe run` line
- [x] references/recipe.md holds the rule against snapshot refs and the `dg credentials set pw/<site>/<name>` line
- [x] No skill file holds a `dg pw --ext fill` line with `--value-env` or `--value-stdin`
- [x] snipe-skill.spec.ts asserts the three byte ceilings
- [x] installed-skill-files, skill-index-docs, no-local-zone, agent-namespacing and skill-size-cap specs pass
- [x] `bun run scripts/skill-tokens.ts --gate` passes with the new `descriptions` value
- [x] `dg doctor snipe --json` lists the skill files check, the extension checks, the `tool-notice` check and the `allow-rule` check
- [x] references/recipe.md holds the rule that the control that places the order is only in `review.buy`
- [x] references/recipe.md holds the rule that the first target of `pages[0]` must not match before the release
- [x] The ADR holds `Status: Accepted`, and `dg adr lint --changed` passes
- [x] A search of the changed files finds no real shop, item, price, person, phone handle, email or home path

#### Acceptance Criteria
- [x] Given the plugin is installed, when the human asks to record a shop, then the skill reads the pages while the human acts, saves a recipe with `dg snipe recipe save` and runs the two test drives
- [x] Given a proven recipe, a time and an amount from the human, when the human asks for a run, then the skill starts `dg snipe run` with `--ext`, `--at` and that `--max-total`, and relays the result word for word
- [x] Given no amount from the human, when the skill starts a run, then the command has no `--max-total`
- [x] Given a run that ended `unknown` or `bought`, when the human says nothing more, then the skill starts no other run for that item
- [x] Given a stop on a bot check, when the skill reports, then it names the reason and does not try another tool
- [x] The runbook has one section for each stop reason, and each quoted message equals the string in the code
- [x] pkg/skills-test passes and the skill token gate passes

## Slice Summaries

## Agent Notes
- (2026-12-21, slice 7) Facts only. The skill has exactly 3 files (SKILL.md 4802 bytes, references/recipe.md, references/run.md). `--find` and `--ext` are in the Usage and the Flags table because tree.json holds them. `snipe-skill.spec.ts` derives the reason list from run.ts (`new Stop("..")`, `reason: ".."`, `STOP_REASON`, `GRANT_REASON` and the one stop-at-review ternary) and the exit codes from `EXIT` in index.ts; the runbook specs read the `## Refusals` table and `### \`reason\`` headings. The measured `descriptions` is 2548 (old 2491); the Budget-Increase line is still due in the PR body, so that box stays open. A temp `DG_HOME` makes `snipe run --ext` end `no-session` (checked with the fake recipe and no browser): the pid file, sessions, pairing, phone and `alert_to` all live under `DG_HOME`. So `snipe-final-check.md` runs H1 to H3 in the real home and keeps a temp home for non-browser commands only. Human decision of 2026-12-21: a `credential` fill in `pages` is refused (27d0f4b5), so the runbooks tell the human to save name, address and card in each shop account and to rely on `review.ready`. The branch entry is `bun pkg/skills-cli/src/index.ts snipe <verb>` from the repo root; the installed `dg` has no `snipe`. H1 median method: 20 runs of `pw --ext count` timed by `bun -e`, with a second figure for process start.
- (2026-12-21, codex round 3) `parseRecipe` refuses a `credential` fill in `pages` with `recipe.<path> fills a normal field from the credential store. The extension fills a stored value only into a password field. Save this value in the shop account.`, profile names included; the card check keeps its own message and runs first. The page-step grant logic is gone from run.ts (`grantForPages`, `lastCredentialPage`); only sign-in grants remain, per origin. The standing order check runs inside the run lock; with `--find` the order key is the product page URL read after the link click. In a `--find` timed run the leading opens of `pages[0]` are sent after the link click by the page loop, not before the watch, because the watch target is on the list page.
- (2026-12-21, slice 6) Facts only. `buy.ts` holds `sendBuyClick(driver, target)` and `resetBuyGuard()`; the flag is per process, so specs that run a buy twice call the reset. The order key is `<shop>|<origin><path>` (`orderKey` in store.ts); `saveOrder` adds or replaces the record of the same run and keeps 200. Order states are `buy-sent`, `bought`, `unknown`, `not-sent`; a post-click update that fails to write is logged and leaves `buy-sent`, which refuses the next run too. Only a buy run with `--max-total` records no proof. The confirmation poll runs `count`, then the challenge check, every 500 ms. The fake shop has `buyDisabled`, `noConfirmation`, `confirmationOnReview`, `challengePath` and `captchaOn: "buy"`; the served fake takes `--no-confirmation` and sends the order to `/processing`. The review checks of the watch step now run before the watched action (6 Codex round 2 fixes in 68178ade). H3 was not run and no human check gated this slice.
- (2026-12-21, slice 5) Facts only. `clock.ts` holds `sleepUntil(instant, { now, sleep })`: chunks of `min(1000, remaining - 2000)` ms above 2 s, then `min(5, remaining)`. `runRecipe` takes `random?` (default `Math.random`, read only after a reload) and `RunOptions` takes `atText` and `find`. The timed unmask is sent at the end of the last prepare phase, only when a page step has `credential`; a sign-in credential keeps its own grant. A page that has no reload shows a new state only when the shop page updates itself; the fake has `selfUpdating` for that. The first step of `pages[0]` with a target is the watch target and the page loop starts after it; an `open` step before it in `pages[0]` is not sent in a timed run. `--find` uses `getByRole('link', { name: '<name>' })` and clicks `<target>.first()`; a dry run lists it as `steps[]` with `page: "find"` and result `found` or `missing`, and it never fails the dry run. `--find` ends `origin-changed` before the challenge check. New reasons: `origin-changed`, `unmask-not-ended`. The fake shop has `disabledUntil`, `rateLimitAt`, `offSiteAt`, `listOffSite`, `selfUpdating`, `offSiteOn`, a `/new` list page, and the served fake takes `--list` (link at `--release-in`) and shows a disabled button until `--release-in` otherwise. The slice 5 tests were written beside the code, not before it. The five Codex findings of slice 4 are fixed in commit 79a012e3.
- (2026-12-21, slice 4) Formats and facts only. The driver is `send(verb, args, timeoutMs?, { credential?, minutes?, off? })`; the options go before `--`. A denied `unmask` arrives as `browser-error` and no answer as `timeout`; both map to `sign-in-needed` for `unmask` only. A step that gets `not-found`, `disabled` or `ambiguous` waits and is sent again for up to 15 s. The fake shop gets `queueOn`, `promptOn`, `payment` and `qty` state, and the served fake takes `--no-payment` and `--qty <n>`; its printed recipe holds `review.ready` (payment, shipping) and `review.quantity`. `review.ready` and `review.quantity` results go in `steps[]` as `page: "review"`, `verb: "check"` with `done`, `failed` or `not-reached`; a dry run lists them `not-reached` (L14). The reasons `checkout-not-ready`, `quantity-not-one`, `no-max-total` and `total-unreadable` end `at-review` with exit 0. `--at` on a run that is not a dry run is refused until slice 5, so the second-prepare `unmask` box stays open. The CLI redaction in `runExt` keeps a total label such as `$1,234.50` and order labels of digits or letters with digits. A-14 (PowerShell and macOS scripts) and A-15 stay unproven; only fake `run` specs cover them. The page loop skips the target wait when a page starts with an `open` step, because the target is on the page that `open` loads. The sign-in count must be exactly 1 match. No Codex review round ran in this slice.
- (2026-12-21) The human moved H1 to H3 to one final sitting after slice 7 (see `## Test Plan`). Slices 4 to 6 build on the fake specs only. `snipe-final-check.md` is the handoff for a new session on the drop machine; it holds placeholders only.
- (2026-12-20, slice 3) The driver sends `["--ext", verb, "--", ...args]`, so recipe text is never read as an option. Slice 4 must add a typed options argument to `send` for `unmask` and `fill --credential`. The dry run counts each target once, as the plan says; if H1 shows a false `missing` on a slow page, slice 4 gives the dry run its 15 s target wait. An agent ran `snipe run --help` and a refused `snipe run` once with no temp `DG_HOME`; no file in the real dg folders changed (checked by modification time).
- (2026-12-20, slice 2) `drop: {}` is refused (`drop.reload` must be a boolean). The `steps` count in `recipe save` and `recipe show` counts page steps only. A skill that names `dg snipe` must name `snipe` in its doctor line (slice 7). The secret check keeps `looksLikeOpaqueId` for `value` fills, as the plan says: a value of 5 or more digits, such as a postal code, is refused, so such a field must come from the browser session or a credential. Card-like test values live in `pkg/skills-cli/__tests__/snipe-fixtures.ts`; if gitleaks flags one, add a fingerprint to `.gitleaksignore`.

## Issues Remediation

## Runbook

Runbook: new docs/runbooks/snipe.md — a new command, a new setting (`plugins.snipe.settings.alert_to`), a desktop notice, an allow rule, a new state file, new stop reasons, and one end state (`unknown`) that needs a manual check by the human

## Build Gate

- The human approved planning only. The build starts after PR B (bundle 035, native age) merges.
- Rebase on origin/master before slice 1. PR B adds a dg command and can add an ADR, so `register-all.ts`, `GOLDEN_COMMANDS`, `tree.json`, `scripts/skill-token-budgets.json` and the next ADR number can change.
- This bundle has the number 036 because 035 is on a branch that is not merged. The folder slug `drop_buy` equals `feature_snake_case` and the branch `feature/drop_buy`. The skill and the command have the name `snipe`.
- The token cost is in `## Token Cost Estimate`. Show it to the human again before the build starts.

## Human Answers

The human gave these answers on 2026-12-20. They are final. Do not ask them again.

- The first item that the human wants to buy is the Midtech Guppy on that shop. The build stops at a usable `--stop-at-review` as early as it can, so the human can test drive it before the drop. The human has the drop time; it is kept out of the repo. The human wants a real buy of 1 at any price (2026-12-20). No code change: the run passes a high `--max-total`, and the recipe checks quantity 1 on the review page. If slice 6 and H3 do not pass before the drop, the run falls back to `--stop-at-review`.
- The first real shop is https://www.sergeknives.com. It is the target of check H4 only. No test, fixture, CI job or agent run opens it, and no recipe for it is committed.

1. Any shop. The human walks a shop once and the skill saves the steps of that shop as a recipe. The next drop on that shop runs with no AI. AI is for recording a recipe and for repair, never at the drop moment.
2. On the review page the default is to buy, but only under a maximum price. A run with no maximum price, or with a total above it (tax and shipping included), stops on the review page and does not buy.
3. The run drives the human's real browser through the dg extension (`dg pw --ext`), where the human is signed in and can take over at once.
4. Plan now. Build after PR B. Include a token cost estimate.
5. Two test-drive flags. A dry run loads the recipe, checks the timing, opens the shop and checks that each step finds its page element, and it changes nothing. A second flag runs the whole flow for real and stops on the last page before the buy click, whatever the maximum price is, with the cart and the review page left open. The first use of a new recipe must be a test drive before that recipe can buy.
6. The name is `snipe`: the skill `/dg:snipe`, the command `dg snipe`, the skill folder and the CLI module.
7. Alerts go to the phone and to a desktop notice. A timed run still needs the phone target.
8. A recipe step never uses trusted input through the debugger.
9. An agent may run `dg snipe` with no permission question. `dg pw-code` stays out of every allow rule.
10. Only a `--stop-at-review` run, or a run with no `--max-total`, that reached the review page proves a recipe. A dry run proves nothing.
11. The timing values stay. The reloads after the first one get a random spread of up to 1 s, to spread the load on the shop.
12. The recommended answer applies to the recipe format, the storage, the flag names, `--allow-repeat` and the tab lifetime.

## Hard Limits

Each limit is a rule in the code and has tests. No flag, setting, environment variable or recipe key turns one off.

- **HL-1 No bot check answers.** The run never answers a CAPTCHA and never tries to pass or hide from a bot check, a queue or a rate limit. On such a page it stops and alerts the human. A recipe step that acts on a bot check is refused when the recipe is saved. The driver sends only nine verbs, never `--trusted`, `eval` or `fetch`. The reload jitter spreads the load on the shop; it is not a way to hide from a bot check, and it changes no stop rule. Tests: slice 2 (recipe rule), slices 3 to 6 (stop on a challenge, the verb set), slice 5 (reload bounds).
- **HL-2 No secret.** No password, card number, CVV or code is in a recipe, a log, a file, an alert or a command argument. Sign-in uses the browser session, or `fill --credential pw/<site>/<name>`, where the extension reads the value from the dg credential store and the CLI holds the name only. Tests: slice 2 (recipe rules), slice 4 (credential sign-in).
- **HL-3 One purchase.** A run sends the buy click at most once. An order record is written before the click. After the click nothing clicks buy again: not this run, and not a later run for the item without `--allow-repeat`. A lost reply or a missing confirmation ends as `unknown`. A confirmation that is already on the page stops the run. Tests: slice 6.
- **HL-4 Test drive first.** A recipe can buy only after a run with the same recipe hash reached the review page, read a total and found one buy button, with no buy click (see OPEN-5). Tests: slices 4 and 6.
- **HL-5 Buy only under the limit.** The buy click needs `--max-total` and a readable total at or under it. No limit, a higher total or an unreadable total stops on the review page. Tests: slice 6.
- **HL-6 Browser rules.** The run never answers a question of the extension. A denied site, a PHI site and a Stop click each end the run. A site in `pw.phi_sites` is refused before any request. Tests: slices 2, 3 and 4.

## Design

### Recipe format

One JSON file for each shop (see OPEN-1). This is the whole key set. Every other key fails the check.

```json
{
  "version": 1,
  "shop": "<shop>",
  "origins": ["https://shop.example.test"],
  "signedIn": "<target>",
  "signIn": [
    { "name": "Email", "verb": "fill", "target": "<target>", "value": "<text>" },
    { "name": "Password", "verb": "fill", "target": "<target>", "credential": "pw/<site>/<name>" },
    { "name": "Sign in", "verb": "click", "target": "<target>" }
  ],
  "drop": { "reload": true },
  "pages": [
    { "name": "item", "steps": [{ "name": "Add to cart", "verb": "click", "target": "<target>" }] },
    { "name": "cart", "steps": [{ "name": "Checkout", "verb": "click", "target": "<target>" }] }
  ],
  "stopIf": [{ "name": "Security code prompt", "target": "<target>" }],
  "review": {
    "total": { "target": "<target>", "currency": "$", "decimal": "." },
    "buy": "<target>",
    "confirmation": "<target>"
  }
}
```

- `signIn`, `drop` and `stopIf` are optional. All other keys are required.
- `origins` are the exact origins that a run can be on. Each other origin is `off-site`.
- A target is a CSS selector or a `getBy` locator. A snapshot ref is refused, because a ref ends with its snapshot (see L3).
- `pages[0]` is the item page. The last page ends on the review page, where the `review` targets are.
- `signedIn` is an element that is on the item page only when the human is signed in.
- A `credential` fill is allowed only in `signIn`, where it fills a password field. The extension fills a stored value only into a password field, so a `credential` fill in `pages` is refused when the recipe is saved. For this drop the shop account holds name, address and card, and snipe fills no profile field. A profile fill from the credential store waits for an extension change after the drop (human, 2026-12-21).
- `stopIf` entries are elements whose presence must stop the run, for example a prompt for a card security code.
- `review.total.target` is the element whose text is the final total. `currency` must be in that text. `decimal` says which mark starts the cents.
- `review.confirmation` is an element of the page that the shop shows after an order.
- The item URL, the time and the maximum price are not in the recipe. They are flags of each run.

### Run phases

| Phase | What happens | Requests |
|---|---|---|
| load | Check the flags, read the recipe, refuse `pw.phi_sites`, check the proof and the order record (buy mode), take the run lock | none |
| prepare | Open the item, origin check, PHI probe, challenge check, visit the other origins, sign-in check and sign-in | `open`, `current`, `selection`, `count`, `unmask`, `fill`, `click`, `check` |
| wait | Sleep to 120 s before the time, prepare again, sleep to the time (timed run only) | none between prepare and the time |
| watch | At the time: reload, poll the first target, reload each 4 s to 6 s, give up after 120 s (timed run only) | `reload`, `current`, `count`, then the first step |
| pages | For each page: wait for its first target, `stopIf` check, origin check, send each step once | `count`, `current`, `click`, `fill`, `check`, `open` |
| review | Wait for the total, challenge check, `stopIf` check, origin check, read the total, probe the buy target | `count`, `current` |
| buy | Order record, one buy click, wait for the confirmation (buy mode only) | one `click`, then `count` and `current` |
| end | Print the JSON result, send the alert on both channels, leave the tab open | none |

A dry run does load and a short prepare (no sign-in steps, no visits to other origins), then counts the targets of `pages[0]`, then ends.

### Run output

`dg snipe run` prints one JSON object on stdout. Progress lines go to stderr with the prefix `snipe:`.

Keys: `run`, `shop`, `item`, `mode`, `status`, `reason`, `page`, `step`, `steps`, `total`, `maxTotal`, `at`, `startsIn`, `leadOk`, `startedAt`, `firedAt`, `endedAt`, `alert`, `notice`. A key with no value is `null`.

- `mode`: `dry-run`, `stop-at-review` or `buy`. A run with no test flag has the mode `buy`, with or without `--max-total`.
- `steps[]`: `{ page, name, verb, result }`. In a dry run `result` is `found`, `missing`, `ambiguous` or `not-reached`. In other runs it is `done`, `failed` or `not-reached`.
- `item` and every other URL: the origin plus the path. No query and no fragment.
- `total` and `maxTotal`: an amount as text, such as `123.45`.
- `alert`: the result of the phone channel: `sent`, `failed` or `off`.
- `notice`: the result of the desktop channel: `sent`, `failed` or `off`. In a dry run `alert` and `notice` are `null`.

| Status | Reasons | Exit |
|---|---|---|
| `dry-run-passed` | none | 0 |
| `dry-run-failed` | `missing-target`, `sign-in-needed`, or a stop reason | 3 |
| `at-review` | `stop-at-review`, `no-max-total`, `over-max-total`, `total-unreadable` | 0 |
| `bought` | none | 0 |
| `unknown` | `buy-reply-lost`, `no-confirmation` | 4 |
| `stopped` | `challenge`, `blocked`, `off-site`, `stuck`, `not-released`, `sign-in-needed`, `site-not-allowed`, `phi-site`, `stopped-by-human`, `no-session`, `browser-timeout`, `browser-error`, `already-ordered`, `buy-not-ready`, `alert-failed`, `state-error` | 3 |

A refusal before any request (a bad flag, a bad recipe, a missing `--ext`, a recipe that is not proven, an order record, no alert target for a timed run) prints one error line and exits 1. A held run lock exits 2.

### Challenge check

The check has two parts. It only finds the reason text. Each page that the recipe does not expect stops the run with or without it, as `stuck` or `off-site`.

- Title part: `current`, then test the title with `/captcha|are you human|verify you are human|just a moment|attention required|access denied|too many requests|\b429\b|waiting room|queue/i`.
- Selector part: one `count` of the selector list `iframe[src*="recaptcha"], iframe[src*="hcaptcha.com"], iframe[src*="challenges.cloudflare.com"], iframe[src*="arkoselabs.com"], iframe[src*="captcha-delivery.com"], iframe[src*="geo.captcha"], #challenge-form, [id^="px-captcha"], [data-sitekey], .h-captcha, .g-recaptcha, .cf-turnstile`. One or more matches is a challenge.
- Path part (human, 2026-12-20: "check for CAPTCHAs as well to be extra safe"): the `current` URL path matches `/\/(checkpoint|challenge|captcha)(\/|$)/i`.
- The check runs in full (title, path and selector parts) in the prepare phase, after every page change of the page loop (each `open`, each acting `click` that changes the URL, and each reload), after a target wait that timed out, on the review page before the total is read, and after the buy click while the run waits for the confirmation.
- A challenge after the buy click ends `unknown` with reason `challenge-after-buy`, sends the alert at once, and never clicks buy again; the human finishes in the open tab.
- After a match the run sends no act request. It stops with the reason `challenge` and alerts the human.

### PHI probe

- `count` and `current` are not page data verbs in the extension (`PAGE_DATA_VERBS`, pkg/extension/lib/background/pw-ext.ts:291). They answer on a site that the human allowed with "Allow (PHI)". The runner reads the total through a `count` label, so it needs its own gate.
- The prepare phase sends one `selection` request, which is a page data verb. The runner does not use the reply text.
- A PHI refusal ends the run with the reason `phi-site` before any `count`.
- A site in `pw.phi_sites` is refused earlier, in the load phase, with no request.

### Alerts

- One alert is one `sendAlert` call. It sends the same text on two channels at the same time: a dg phone text to `plugins.snipe.settings.alert_to`, and a desktop notice with the title `dg snipe`.
- The result key `alert` is the phone result. The result key `notice` is the desktop result.
- Only the phone channel gates. A timed run is refused with no `alert_to`, and an armed alert whose phone result is not `sent` stops the run before the wait. A desktop notice alone never arms a timed run, because the human can be away from the desk.
- A notice that fails, or a machine with no notice tool, never stops a run and never changes a status or an exit code.
- The notice has no setting. The helper sends when a tool exists.
- The helper starts the tool with an argument array and no shell. The text is never part of a command string or a script text, and the caller gives plain text.

| Platform | Tool | How the text goes in |
|---|---|---|
| Linux, not WSL | `notify-send` | Two arguments after `--` |
| macOS | `osascript` | Two run arguments of one fixed script |
| WSL and Windows | `powershell.exe` | One base64 line on stdin, read by one fixed script |

PowerShell reads every argument after a `-Command` string as script text. So that path alone gets the text on stdin and not as an argument.

### Timing

- Only `--at` sets the time. It needs an offset or `Z`. No local time is guessed.
- The first watch request is sent at the first clock read that is at or after the time. The wait reads the clock every 5 ms in its last 2 seconds.
- The real precision is the sum of three parts: the error of the computer clock against the shop clock, up to 5 ms of the wait loop, and one relay round trip for each verb (see A-4). This plan promises no value below 250 ms.
- Values, in one place in run.ts (see OPEN-7): lead 120 s, watch poll 250 ms, reload gap 5 s with a jitter of up to 1 s, at most 25 reloads, watch window 120 s, target wait 15 s at 100 ms, confirmation wait 30 s at 500 ms.
- Reloads: the first one is at the time and has no jitter. Each later gap is 5 s plus or minus up to 1 s at random, from the `random` dep. The cap of 25 stays. With gaps of 4 s the cap is reached about 96 s after the time; the watch then polls with no reload until the window ends.
- The jitter spreads the load on the shop, so that a run does not hit the shop on a fixed beat. It is not a way to hide from a bot check: the challenge check and every stop rule stay the same.

## Code Structure

### Driver over runExt

- **Decision:** One module sends every browser request. It calls `runExt` in process, allows nine verbs, sets a deadline for each call and gives each reply a class.
- **Home:** `pkg/skills-cli/src/snipe/driver.ts`
- **Rationale:** `runExt` already checks the request, sends the PHI list, redacts the reply and cancels on a signal. One process has no start cost for each step. A closed verb list in one file is the test point for HL-1.
- **Alternatives:** One `dg pw --ext` process for each step — a process start in the hot path, and the argv is visible in the process list; a new client on the `/cli` socket — it copies the checks of `runExt`.
- **Applies to:** slices 3, 4, 5, 6

### Runner and its seams

- **Decision:** `runRecipe(recipe, options, deps)` holds the phases. `deps` holds the driver, `now`, `sleep`, `random`, the state store and the alert sender, which returns `{ alert, notice }`. `sleepUntil` is in `clock.ts`. The buy click is one function with a module-level flag.
- **Home:** `pkg/skills-cli/src/snipe/run.ts`, `pkg/skills-cli/src/snipe/clock.ts`
- **Rationale:** The seams follow `ClockoutDeps.now` and `SignInDeps.sleep`. A fake clock makes the timing tests exact. One buy function makes "at most one click" a property of one place.
- **Alternatives:** Real timers in tests — slow and not exact; a buy step inside the page loop — the send-once rule would be shared with steps that can be sent again.
- **Applies to:** slices 3, 4, 5, 6

### Recipe, store and total

- **Decision:** Pure checks and the hash are in `recipe.ts`. Files, the state file and the locks are in `store.ts`. The amount parser is in `total.ts`. The command flow and the JSON output are in `index.ts`.
- **Home:** `pkg/skills-cli/src/snipe/recipe.ts`, `pkg/skills-cli/src/snipe/store.ts`, `pkg/skills-cli/src/snipe/total.ts`, `pkg/skills-cli/src/snipe/index.ts`
- **Rationale:** It mirrors the clockout split of pure rules and flow. The pure parts get unit tests with no fake browser.
- **Alternatives:** One `snipe.ts` file — it mixes rules, files and the browser; the amount parser in pkg/common — it has one caller today.
- **Applies to:** slices 2, 4, 6

### One fake shop

- **Decision:** `shopFetch(request, state)` is the one definition of the fake shop. The specs call it in process through `fakeExt` and happy-dom. `scripts/snipe-fake-shop.ts` serves the same function on 127.0.0.1 for the human-run checks.
- **Home:** `pkg/skills-cli/__tests__/snipe-shop.ts`, `pkg/skills-cli/__tests__/snipe-fixtures.ts`, `scripts/snipe-fake-shop.ts`
- **Rationale:** The page that the specs prove is the page that the human sees in the real browser. A buy on the served fake shop is the only full check of the buy path that costs no money.
- **Alternatives:** A hand-made state model for the specs and a different served page — the two can drift; a real browser in CI — CI has no paired extension.
- **Applies to:** slices 3, 4, 5, 6

### Desktop notice helper

- **Decision:** One shared function, `sendDesktopNotice({ title, body }, seams)`, shows a plain desktop notice with the tool of the platform and returns `sent`, `failed` or `off`. It never throws.
- **Home:** `pkg/common/src/node/notice.ts`, exported from `pkg/common/src/node/index.ts`
- **Rationale:** dg had no notice helper, and the house rule puts a helper that any sibling can use in the shared module. `pkg/common/src/node/clipboard.ts` is the model: one function, a tool for each platform, and seams for tests. `dg adr relevant` lists no record for the path.
- **Alternatives:** A local function in `snipe/alert.ts` — the next command that needs a notice would copy it; the `--on-message` hook of the phone listener — it runs on the machine that gets a phone message, only while a listener is open, with a command that the human set up, so a run cannot depend on it; a notice package from npm — a new dependency for three short argument lists.
- **Applies to:** slice 4

## Limits From The Code

These facts come from the code and the ADRs. They limit the design. The ADR of slice 1 lists each one.

- **L1 No wait verb.** `pw --ext` has no `wait` verb (pkg/skills-cli/src/pw/ext.ts, `POSITIONALS`), and ADR 0035 says a new verb needs an ADR. The runner waits by a poll with `count`.
- **L2 A click does not wait.** `click` answers at once with `No element matches <target>.` or `<element> is disabled.` (pkg/extension/lib/features/pw-ext-page.ts:524-606). The page function returns before it acts in both cases. That is what makes the send-once rule safe.
- **L3 Refs do not last.** A ref such as `e4` comes from the last snapshot of the tab (ADR 0035: "Keep no element handle or fingerprint"). A recipe uses CSS selectors and `getBy` locators.
- **L4 Text can be read in one way.** `eval` runs `(0, eval)` in the MAIN world (pkg/extension/lib/background/pw-verbs/page.ts:30-39), so a page with a strict content security policy refuses it. `snapshot` prints the whole page. `count` prints the label of each match, cut at 80 characters, and an `aria-label` wins over the visible text (pw-ext-page.ts:106-108, 181-228, 553-570). The runner reads the total from a `count` label.
- **L5 One request for each verb.** Each verb is one relay request to the extension, with a 120 s default limit (pkg/common/src/pw-ext-format.ts:92). No one measured the round trip. H1 measures it.
- **L6 The run needs the dg session of its caller.** `runExt` finds the session from `DG_SESSION_ID` or from the working folder (pkg/common/src/node/cli-client.ts:96-144). A daemon job has no session, no terminal and a 30 s start tick (docs/jobs-and-services.md:100-115; pkg/dg-daemon/src/jobs/runner.ts:25). So the run waits in its own process, and the skill starts a timed run with `dg bg run`, which keeps the caller's environment. A session claim ends 24 hours after its last CLI socket (pkg/dg-daemon/src/session/liveness.ts), so `--at` is at most 23 hours ahead. `dg daemon stop` or `restart` ends every session and the run.
- **L7 The tab does not stay for good.** The extension closes the tabs that the agent opened when the dg session ends, and closes the group after 60 minutes with no agent verb and no activity of the human in it (ADR 0072). A tab that the human handed over from the popup is never closed. The run never sends `close`. See OPEN-9.
- **L8 The browser asks about each new site.** The first verb on a new site in a session opens a question in the browser. No answer in 60 s is a refusal (ADR 0045). A "30 days" answer lasts across sessions (ADR 0065). The CLI cannot answer it. The prepare phase is where the questions must come.
- **L9 A stored password needs a click from the human.** `fill --credential` needs an `unmask` grant for the page. The human gives it in a browser question. It lasts 1 to 60 minutes and cannot be remembered (ADR 0041, ADR 0062). So a sign-in from the credential store works only while the human is at the browser. The field must be on `https`, or on `http` at `localhost` or `127.0.0.1`.
- **L10 Stop is final.** After a Stop click every later verb of the session fails (ADR 0045). The run ends. A new run needs a new dg session.
- **L11 PHI.** A site in `pw.phi_sites` or allowed as PHI refuses the page data verbs. `count` is not one of them (see `### PHI probe`).
- **L12 No step inside an iframe.** A CSS target is looked up in the top document and its open shadow roots (pw-ext-page.ts:504-521). An element inside an iframe needs a frame ref from a snapshot (ADR 0062), and a recipe cannot hold a ref. A shop whose cart, checkout or buy button is inside an iframe stops with `stuck`.
- **L13 A long wait loses the tab group, not the site answers.** The idle close after 60 minutes closes the group and removes only the site list that is kept for the group key (`closeIdleGroups` in pkg/extension/lib/background/daemon-link.ts:695-698; `dropKeptSites` in pkg/extension/lib/background/session-control.ts:163-167). The site answers of the live session stay until a Stop or the end of the session (`stop` and `forget` in session-control.ts). The next `open` of the session starts a new group (pkg/extension/__tests__/agent-tabs-idle.spec.ts:151). So in a timed run that starts more than 60 minutes ahead, the second prepare phase opens a new tab and gets no new site question. Two things do not survive that wait: an `unmask` grant, which ends with its tab group (ADR 0041), and the place of a handed-over tab in the group. A sign-in from the credential store in the second prepare phase needs the human again.
- **L14 The dry run sees one page.** A run that changes nothing cannot put an item in the cart, so it cannot reach the cart, the checkout or the review page. `--dry-run` checks the sign-in and the steps of `pages[0]` and reports every later step as `not-reached`.

## Reuse

Searched: `plugins/dg/skills/*`, `pkg/skills-cli/src` (`pw`, `clockout`, `bg`, `credentials`, `inbox`, `doctor`, `utils`), `pkg/common/src`, `pkg/dg-daemon/src/jobs`, `pkg/dg-agent/src/phone`, `pkg/extension/lib`, `docs/adr` and `.agents/decisions`.

| Need | Reuse | Where |
|---|---|---|
| Send a verb to the real browser | `runExt`, `ExtDeps`, `ExtClient` | pkg/skills-cli/src/pw/ext.ts |
| Cancel a call | the `onInterrupt` seam of `ExtDeps` | pkg/skills-cli/src/pw/ext.ts:66-99 |
| `--ext` flag and its guard | `addExtOption`, `assertExtensionInstalled` | pkg/skills-cli/src/utils/ext-flag.ts, pkg/skills-cli/src/utils/cli-only.ts |
| Target size limit | `PW_EXT_MAX_TARGET_BYTES` | pkg/common/src/pw-ext-limits.ts |
| Credential name check | `parsePwExtCredentialRef` | pkg/common/src/pw-ext-credential-format.ts |
| Origin form and PHI list | `isSiteKey`, `isPhiSite`, `readDgToml(...).pw.phi_sites` | pkg/common/src/phi-sites.ts, pkg/common/src/node/dg-toml.ts |
| Token shape test | `looksLikeOpaqueId` | pkg/common/src/pw-ext-network.ts |
| Paths | `resolveDgPaths()` (`dataDir`, `stateDir`) | pkg/common/src/node/dg-paths.ts |
| Private files | `ensurePrivateDir`, `writeFileAtomic` | pkg/common/src/node/fs.ts |
| Locks | `withFileLock` | pkg/common/src/node/file-lock.ts |
| Sleep and limits | `wait`, `withTimeout` | pkg/common/src/async.ts |
| Clock seam | the `now` and `sleep` deps pattern | pkg/skills-cli/src/clockout/index.ts, pkg/skills-cli/src/inbox/proton-pw.ts |
| Start a dg program | `programCommand("dg-agent", ...)` | pkg/common/src/node/program.ts, as pkg/skills-cli/src/install/phone-listener.ts does |
| Alert | `dg agent phone text <target> -` | pkg/dg-agent/src/phone/commands.ts |
| Desktop notice model | `ClipboardSeams`, `runCapture` with `timeoutMs`, `isWSL` | pkg/common/src/node/clipboard.ts, pkg/common/src/node/process.ts |
| Plugin setting | `plugins.<name>.settings` | pkg/skills-cli/src/clockout/config.ts |
| Background start | `dg bg run` | pkg/skills-cli/src/bg/jobs.ts |
| Doctor | `extensionChecks`, `allowRuleCheck`, `anyToolCheck`, `skillFilesCheck` | pkg/skills-cli/src/doctor/checks.ts |
| Local test site pattern | `Bun.serve` on 127.0.0.1 | pkg/skills-cli/__tests__/pw/e2e/fixture-site.ts |
| DOM in specs | happy-dom, already a dev dependency | pkg/skills-cli/package.json |
| Command and skill form | the clockout change | pkg/skills-cli/src/commands/clockout.ts, plugins/dg/skills/clockout |

New code, because nothing fits: the recipe check, the runner, the amount parser, the fake shop, the alert wrapper and the desktop notice helper. dg has no wait-until helper, no desktop notice helper and no setting for the owner's phone handle. The `--on-message` hook of the phone listener is not a notice for a run: it acts on the machine that gets a message, and only while a listener is open. `dg track` (ADR 0068) is Proposed and has no code.

## Open Decisions

The human answered OPEN-1 to OPEN-10 on 2026-12-20. Each `[RESOLVED]` item is final, and the checklists above follow it. In OPEN-3 and OPEN-10 the human chose an answer that differs from the recommendation of the planner. In OPEN-7 the human kept the values and added a jitter. No item is open.

- **[RESOLVED] OPEN-1. Recipe format.** Answered 2026-12-20. Decision: one JSON file for each shop with four verbs (`open`, `click`, `fill`, `check`), CSS or `getBy` targets, pages and a review block. A recipe holds no code. In: `### Recipe format`; slice 2.
- **[RESOLVED] OPEN-2. Where recipes and the state file live.** Answered 2026-12-20. Decision: JSON files outside the repo: recipes in `<dataDir>/snipe/recipes/`, and one state file in `<stateDir>/snipe/state.json`. The ADR says that the files move to dg.db when a `snipe_` domain is worth that work. A recipe names a shop, so it never goes into the public repo. In: the slice 2 store items; `## Rollback`.
- **[RESOLVED] OPEN-3. Alert channel.** Answered 2026-12-20. Decision: two channels for each alert: a dg phone text to `plugins.snipe.settings.alert_to`, and a desktop notice. dg had no notice helper, so slice 4 adds the smallest one in pkg/common. A timed run still needs the phone target, and only the phone result can stop a timed run before the wait. A missing notice tool never fails a run. In: `### Alerts`; `### Desktop notice helper`; the slice 4 notice and alert items; the slice 5 armed alert item; A-14.
- **[RESOLVED] OPEN-4. Names of the two test-drive flags.** Answered 2026-12-20. Decision: `--dry-run` and `--stop-at-review`. In: slices 3 to 7.
- **[RESOLVED] OPEN-5. What proves a recipe.** Answered 2026-12-20. Decision: only a run that reached the review page, read a total and found one buy button, with no buy click: a `--stop-at-review` run, or a run with no `--max-total`. A `--dry-run` pass alone proves nothing, because a dry run never sees the cart, the review page or the buy button. The proof holds the recipe hash, so a repair needs a new test drive. One limit stays: no test drive can prove `review.confirmation` without a purchase, so a wrong confirmation target ends the first buy as `unknown`, never as a second click. In: HL-4; the proof items of slices 3, 4 and 6.
- **[RESOLVED] OPEN-6. One more order of the same item.** Answered 2026-12-20. Decision: the flag `--allow-repeat` on that run. No file is edited and no record ends by itself. In: slice 6.
- **[RESOLVED] OPEN-7. Timing and reload values.** Answered 2026-12-20. Decision: keep the values: prepare 120 s before the time; watch for 120 s; read the page every 250 ms; at most 25 reloads in a run. The first reload is at the time, with no jitter. Each later reload waits 5 s plus or minus up to 1 s at random. The jitter spreads the load on the shop. It is not a way to hide from a bot check. The random source is a dep, so the tests are fixed. In: `### Timing`; HL-1; the slice 5 watch items and tests; the slice 1 reload rule.
- **[RESOLVED] OPEN-8. Trusted input.** Answered 2026-12-20. Decision: no. A recipe step never uses `--trusted`. A shop whose buttons ignore synthetic clicks cannot be sniped: the run stops with `stuck` and the human finishes by hand. In: HL-1; the verb list of the driver; Scope Excluded.
- **[RESOLVED] OPEN-9. How long the page stays open.** Answered 2026-12-20. Decision: accept the tab lifetime of the extension (ADR 0072). The skill says how long the page stays, and a human who wants more hands over a tab of their own from the extension popup before the run. A hand-over helps only when the run starts less than 60 minutes before the time (see L13). In: L7; L13; the slice 7 tab facts.
- **[RESOLVED] OPEN-10. A permission question for each `dg snipe` call.** Answered 2026-12-20. Decision: an agent may run `dg snipe` with no permission question. `dg doctor snipe` proposes the allow rule `Bash(dg snipe:*)`, as for the other commands, and the skill names that rule in `allowed-tools`. No rule of this skill covers `dg pw-code`, so the skill never uses `Bash(dg:*)`. A purchase run can then start with no tool question. The guards are `--max-total`, the proof and the one-buy rule, and the skill takes `--max-total` and `--allow-repeat` only from the words of the human. The rule does not cover `dg bg run`, which starts a timed run, nor `dg pw` and `dg credentials`; doctor proposes a separate rule for each of them. With the `bg` rule a timed purchase run also starts with no tool question. In: the slice 2 doctor items; the slice 7 frontmatter and gates; the slice 1 allow rule items; D-5.

Decided from the code and the brief. These are not questions.

- **[DECIDED] D-1. TypeScript.** `dg snipe` is a TypeScript command in pkg/skills-cli. docs/contributing.md says "Write TypeScript for Bun", ADR 0058 stage 3 has not started, and the newest commands (clockout, standup, format, stat) are TypeScript. The native front door sends an unknown command to the Bun program, so `native/` does not change.
- **[DECIDED] D-2. `--ext` is required on `run`.** ADR 0028 makes `--ext` the only switch for the extension, and ADR 0035 treats it as the explicit grant.
- **[DECIDED] D-3. Foreground wait.** See L6. The skill starts a timed run with `dg bg run`.
- **[DECIDED] D-4. In-process `runExt`.** See `### Driver over runExt`.
- **[DECIDED] D-5. The skill names only `Bash(dg snipe:*)`.** The house form `Bash(dg:*)` would also cover `dg pw-code`, which the pw skill forbids in an allow rule. See OPEN-10.
- **[DECIDED] D-6. PHI.** See `### PHI probe`.
- **[DECIDED] D-7. Limits only by flag.** `--max-total` and `--allow-repeat` come from the command line of one run. This follows the `--unrestricted` rule of bundle 034.

## Assumptions

No one confirmed these. Each one is "confirm at build". When one is wrong, stop, record the fact under Agent Notes and change this plan before more code.

- **[ASSUMED] A-1.** The reply formats of `count`, `click`, `fill` and `current` are as the code reads on origin/master f4899edb. H1 confirms them in the real browser.
- **[ASSUMED] A-2.** The label that `count` prints for the total element is its visible amount. It is not when the element has an `aria-label`, a `title` or more than 80 characters of text. The recipe guide tells the recorder to pick another element then.
- **[ASSUMED] A-3.** The redaction in the extension and in `runExt` keeps an amount such as `$1,234.50` and an order number unchanged. Slice 4 proves the CLI side with a spec. H2 proves the extension side.
- **[ASSUMED] A-4.** One `--ext` verb takes about 50 to 150 ms. No one measured it. H1 records the median of 20 `count` calls. When it is above 300 ms, stop and report before slice 5.
- **[CONFIRMED] A-5.** The site answers of a session stay when the tab group closes after 60 minutes idle. The planner read the code on 2026-12-20; see L13.
- **[ASSUMED] A-6.** A tab that the human hands over from the popup becomes the selected tab of the group, so `open` uses it. H2 checks this.
- **[ASSUMED] A-7.** `withFileLock` ends with an error after a short wait when another process holds the lock. Read pkg/common/src/node/file-lock.ts before the run lock is written.
- **[ASSUMED] A-8.** `dg agent phone text <target> -` reads the text from stdin and exits non-zero when the contact does not exist or no relay took the message.
- **[ASSUMED] A-9.** The titles and selectors of `### Challenge check` are a first list. They change only the reason text.
- **[ASSUMED] A-10.** `runExt` can run many times in one process and leaves no listener behind when the `onInterrupt` seam is given.
- **[ASSUMED] A-11.** PR B changes neither `runExt`, `ExtDeps` nor the `fill --credential` path.
- **[ASSUMED] A-12.** happy-dom answers the simple CSS selectors of the fixtures as Chromium does. Fixture recipes use CSS only, because `getBy` locators live in the extension.
- **[ASSUMED] A-13.** The native daemon keeps the 24 hour session claim of the Bun daemon (native/src/Dg.Daemon/Sessions/SessionConfig.cs).
- **[ASSUMED] A-14.** One fixed PowerShell script can show a Windows toast from `powershell.exe` with no extra module, and it can read one line from stdin when `-Command` holds a string. One fixed `osascript` script can show a notice from its run arguments. Nobody checked these two paths: the planning machine is Linux with `notify-send`. Confirm each one at build on a WSL, Windows or macOS machine when one is at hand. When none is, say in the build PR body that the path has only tests with a fake `run`.
- **[ASSUMED] A-15.** `notify-send` takes `--` as the end of its options, so a body that starts with `-` is safe. H2 confirms the Linux path in the real desktop.

## Test Plan

The Testing Criteria of each slice are the test list. This section fixes how the tests run. No test makes a real purchase, and no test goes to a real shop.

- **Order.** Write the Contracts tests of a slice first and see them fail. Then write the code.
- **Pure specs.** `snipe-recipe.spec.ts`, `snipe-total.spec.ts` and `snipe-clock.spec.ts` test the rules with no browser fake.
- **Flow specs.** `snipe-dry-run.spec.ts`, `snipe-run.spec.ts`, `snipe-timed.spec.ts` and `snipe-buy.spec.ts` run the real `runExt` with `fakeExt` at the `ExtDeps.connect` seam. The fake calls the fake shop as a function. A fake clock gives `now` and `sleep`. The phone sender and the notice sender are fakes at their seams, so no spec starts `dg-agent` or a notice tool.
- **Helper specs.** `pkg/common/__tests__/notice.spec.ts` tests the argument list and the stdin of each tool with a fake `run` and a fake `which`, in the form of `clipboard.spec.ts`. No spec shows a real notice.
- **Random.** Each timed spec gives a fixed `random`. No spec depends on `Math.random`.
- **No network, no browser, no phone.** A spec opens no socket. A spec that needs a home uses a temp `DG_HOME`.
- **The one-buy check.** Every flow spec file has an `afterEach` that fails when one run made `buyPosts()` rise by more than 1.
- **The verb check.** Every flow spec file has an `afterEach` that fails when the fake recorded a verb outside the nine of the driver.
- **Skill text specs.** `pkg/skills-test/__tests__/snipe-skill.spec.ts`, in the form of `clockout-skill.spec.ts`.
- **Commands.** In `pkg/common`, `pkg/skills-cli` and `pkg/skills-test`: `bun test` and `bun run lint`. At the repo root: `bun scripts/completion-trees.ts --check`, `bun run scripts/skill-tokens.ts --gate` and `dg adr lint --changed`.
- **Review.** Three local Codex rounds for each change (`/dg:review-loop -p codex`). No local Copilot.

Human-run checks. CI cannot drive the paired extension, so these are outside the test suite. The human runs them, or an agent starts the commands while the human is at the browser and says so. An agent never answers a question in the browser.

Order change (2026-12-21, human decision): the human is away from the browser during the build. H1, H2 and H3 no longer gate slices 4, 5 and 6. The build runs slices 4 to 7 with the fake specs only. Then the human runs H1, H2, H3 and H4 in one sitting, in that order, on the machine that runs the real drop, from `docs/runbooks/snipe-final-check.md`. A-1 and A-4 stay unproven until H1. Every reply parser stays in `driver.ts`, so a failed H1 has a small fix. A failed H1, or an H1 median above 300 ms, stops the sitting until the fix lands.

- **H1, after slice 3.** Start `bun scripts/snipe-fake-shop.ts`. Save its recipe with `dg snipe recipe save`. Run `dg snipe run <fake shop> --item http://127.0.0.1:4173/item --ext --dry-run`. Pass: `dry-run-passed`, the real replies equal the fake, and the median `count` time is written under Agent Notes.
- **H2, after slice 4.** Run the same with `--stop-at-review`. Pass: the browser is on the review page of the fake shop, the printed total equals the page, the fake shop counted 0 orders, the tab is still open, and the human saw one desktop notice with the alert text (the result has `notice: "sent"`). Repeat one time with a tab that the human handed over from the popup.
- **H3, after slice 6.** Start the fake shop with `--release-in 180`. Run with `--at` 3 minutes ahead and a `--max-total` above the fake total. Pass: `bought`, one phone text and one desktop notice, and the fake shop counted exactly 1 order. Run the same command again. Pass: it is refused by the order record. Then start the fake shop with `--no-confirmation` and run with `--allow-repeat`. Pass: `unknown`, an alert, and exactly 1 more order. H3 needs an alert target: the human sets `plugins.snipe.settings.alert_to` to a phone target of their own first.
- **H4, a real shop, by the human only.** The first shop is https://www.sergeknives.com. When the human chooses, they record a recipe for that shop on a normal item and run `--dry-run`, then `--stop-at-review`. This is not a build gate, and no agent runs it. A real buy is never part of a test. The first real buy is the human's own run at a real drop. Before the first real drop, the human runs a practice run: `--stop-at-review` on an item that is in stock, which proves the sign-in, `review.ready` (payment, shipping) and `review.quantity`, and then the human empties the cart. The human repeats it on the day of the drop, at least 1 hour before.

## Risks

| Risk | Early signal | Answer |
|---|---|---|
| The real reply formats differ from the fake | H1 fails | Fix the fake and the parsers in `driver.ts` before H2 |
| The relay is too slow for a drop | H1 median above 300 ms | Stop the final check and report; one kept client connection is a later option |
| A shop ignores synthetic clicks | H4 stops with `stuck` on the first click | OPEN-8; the human finishes by hand |
| The cart or the buy button is inside an iframe | The recorder finds no CSS target with 1 match | L12; that shop is not supported in this version |
| A double buy | Any spec where `buyPosts()` rises by 2 | HL-3: the order record before the click, one buy function, no retry, `unknown` |
| A recipe step in `pages` places the order | A `--stop-at-review` run on the fake shop counts an order | The recipe check refuses a step with the `review.buy` target; the recipe guide puts the order control only in `review.buy`; the human watches the first `--stop-at-review` run |
| The first target matches a control that is not live yet | A dry run before the release reports the first step as `found` | The recipe guide: the target must match only the live control; else the one send is used and the run ends `stuck` |
| The wrong element is read as the total | The printed total in a `--stop-at-review` run differs from the page | The skill asks the human to compare them before the recipe is used to buy |
| The price changes between the read and the click | none | The read is the last request before the click; the window is one round trip |
| The computer clock is wrong | `not-released`, or a late first step | The runbook says to keep time sync on; the watch window covers a clock that is late |
| The dg session ends during the wait | `no-session` | The alert says so; the skill tells the human to keep the agent session and the daemon up |
| The human is away when the browser asks | `site-not-allowed` or `sign-in-needed` | The prepare phase asks early; the armed alert proves the alert path; a "30 days" site answer |
| A recipe breaks after a shop redesign | A dry run reports `missing` | Repair with AI, then a new `--stop-at-review` |
| The alert is not sent | `alert: failed`, or `alert-failed` before the wait | The armed alert fails early; the status never changes |
| No desktop notice tool, or no desktop session | `notice: off` or `notice: failed` | The phone channel is the one that gates; `dg doctor snipe` warns; the run never fails for it |
| The toast script or the macOS script does not work | The A-14 check fails, or `notice: failed` on that platform | Fix the fixed script; the phone alert still goes out |
| The allow rule lets a purchase run start with no tool question | none | `--max-total`, the proof and the one-buy rule; the skill takes the limit and `--allow-repeat` only from the words of the human |
| A fixed reload beat loads the shop | none | The jitter of up to 1 s and the cap of 25 reloads |
| A shop forbids automated buying in its terms | none | The runbook tells the human to read the terms of the shop; the choice is the human's |
| PR B conflicts | A rebase conflict in `register-all.ts`, `tree.json` or the budgets | `## Build Gate` |

## Rollback

- The change adds files, one export in `pkg/skills-cli/src/pw/ext.ts`, one export line in `pkg/common/src/node/index.ts`, and the usual register lines of a new command. It has no schema step, no extension change, no daemon change and no new section in `config.toml`.
- To remove it, revert the build PR. The command, the skill and the doc rows go away together.
- The notice helper in pkg/common has one caller. The revert removes it with the rest.
- An allow rule `Bash(dg snipe:*)` that the human added on the advice of doctor stays in the settings of the human after a revert. It matches no command then.
- User data stays in `<dataDir>/snipe/` and `<stateDir>/snipe/`. It holds no secret. The runbook says how to delete it. The order records go away only when the human deletes the state file.
- To stop a run: stop the process, or click Stop in the browser. The run lock ends with the process.
- To drop a bad recipe: save a fixed one. Its proof no longer counts.
- A build that stops early is safe: no code clicks buy before slice 6, so slices 2 to 5 give a tool that can only test drive.

## Token Cost Estimate

`dg spec estimate` on this plan (dg 9.16.0), 2026-12-20:

- balance: 7 slices, 48 agent calls (14 haiku, 28 sonnet, 6 opus, 0 fable), up to 2 correction rounds
- cheap: 7 slices, 48 agent calls (14 haiku, 28 sonnet, 6 opus, 0 fable), up to 1 correction round
- expensive: 7 slices, 48 agent calls (14 haiku, 23 sonnet, 11 opus, 0 fable), up to 2 correction rounds

Rough tokens for the build on the balance profile. The rate is the one of the PR B estimate (about 1.5 to 2.5 million tokens for a code step), cache reads included. The numbers are a guess, not a measurement.

| Slice | Size | Tokens (million) |
|---|---|---|
| 1 snipe-adr | docs, medium | 0.5 to 1.0 |
| 2 recipe-store | code, high | 1.5 to 2.5 |
| 3 dry-run | code, high; the fake shop and the driver | 2.0 to 3.5 |
| 4 run-to-review | code, high; with the notice helper in pkg/common (about 0.4 to 0.5) | 2.4 to 4.0 |
| 5 timed-drop | code, high, smaller; with the reload jitter (about 0.1) | 1.6 to 2.6 |
| 6 buy-under-limit | code, high | 1.5 to 2.5 |
| 7 snipe-skill-docs | docs, medium | 1.0 to 2.0 |
| Total | | 10.5 to 18.1 |

The answers of 2026-12-20 changed the total from 10 to 17.5 million to 10.5 to 18.1 million. The notice helper is the main part of the rise. The return to the normal doctor check in slice 2 saves a small amount that the table does not show.

- The local Codex review rounds use Codex tokens, which are not in the table.
- The human-run checks H1 to H3 cost few tokens and need the human at the browser three times.
- This plan step cost about 2 to 2.5 million tokens, with the update for the answers of the human.
- The house rule of /dg:spec keeps cost out of a plan file. The brief for this bundle asked for the estimate here. Run `dg spec estimate` again at the approval step.

## Token Budget Impact

- `descriptions` in scripts/skill-token-budgets.json is 2491, and the tree measures 2490 on origin/master f4899edb. The script counts the bytes of each SKILL.md frontmatter block, divided by 4 and rounded up.
- The snipe frontmatter is about 240 bytes with the `allowed-tools` line, so `descriptions` grows by about 60, to about 2550. PR B and other work can change the base first. Set the budget to the value measured at build time.
- The build PR body must hold `Budget-Increase: skill-token-budgets:descriptions <old> -> <measured> because the snipe skill is new`.
- SKILL.md has a hard cap of 8192 bytes (skill-size-cap.spec.ts). This plan sets 7000 bytes for SKILL.md and 5000 bytes for each of the two reference files. A run of the skill loads SKILL.md and one reference file: about 3000 tokens.
- A run of `dg snipe run` itself uses no AI tokens.
- The spec PR changes no skill file and needs no Budget-Increase line.

## Privacy Rules

dg-ai is a public repository. These rules are hard rules for code, tests, fixtures, skill text, docs, commit messages and PR bodies.

- No real shop, item, price, drop time, person, phone handle, email or personal path.
- Use placeholders in text and samples: `<shop>`, `<url>`, `<amount>`, `<time>`, `+<handle>`, `pw/<site>/<name>`, `shop.example.test`.
- Fixtures use `http://127.0.0.1:4173`, `shop.example.test`, the shop name `fake-shop`, the item `Item A` and the total `123.45`.
- A recipe of the human never goes into the repo, a commit, a PR or an issue. It names a shop that the human buys from.
- The fake stored password is one constant in `snipe-fixtures.ts`, with a value that no secret scanner flags, such as `not-a-real-password`. Only the fake shop holds it. `.gitleaks.toml` allows a fake value only in that file, and only slice 2 edits `.gitleaks.toml`.
- stdout, stderr, the alert text on both channels and the state file hold no URL query, no fragment, no credential value and no page text other than the total.
- Agent Notes hold reply formats and times only. They hold no real URL, no real total and no screen text of a real shop.
- A human-run check on a real shop (H4) leaves no output in the repo, a commit or a PR.
