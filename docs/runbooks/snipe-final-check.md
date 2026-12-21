---
title: Snipe final check
purpose: Hand a new agent session the steps to check dg snipe on the drop machine, from setup to the drop run.
owner: dg maintainers
last_verified: 2026-12-21
tags:
  - team:dg
  - component:snipe
  - type:cli
---

# Snipe final check

You are a new agent session (Codex or Claude) on the machine where a human will run a real drop with `dg snipe`. You have no earlier context. This page is your whole brief. Work through it in order. Report back at the end.

> **Hard limits.** These never change.
>
> - The agent never runs `dg snipe run` against a real shop. The human types those commands (H4 and the drop). You may run `dg snipe run` only against the fake shop on `127.0.0.1` (H1 to H3), and only while the human sits at the browser and knows it.
> - The agent never answers a browser question and never clicks Allow. The human does.
> - The agent never solves a CAPTCHA, a queue or a rate limit page, and never tries to hide from one. On any of them, stop and tell the human.
> - For H1 to H3 you run the commands yourself in the human's real dg home, while the human watches and clicks Allow. After H3 you remove the `fake-shop` records (see below). Use a temp `DG_HOME` only for commands that need no browser, such as `recipe save`, `recipe show` and `--help`. Do not use one for an `--ext` run. The daemon, the session, the pairing, the phone contacts and `alert_to` all live under `DG_HOME`, so a run in a temp home ends `no-session`. H1 to H3 write only records for the shop name `fake-shop` in the real dg folders.
> - Put no secret in any file, command, alert or report: no password, card number or code. No real shop, item, price, time, person, handle or email in anything you write.
> - Do not edit code, the recipe store or the state file. If a check fails, stop and report.

## What you check

| Check | Where | Who runs it |
|---|---|---|
| H1 | Fake shop, `--dry-run`, reply formats, timing | You, with the human at the browser |
| H2 | Fake shop, `--stop-at-review`, desktop notice | You, with the human at the browser |
| H3 | Fake shop, timed buy, order record, `unknown` | You, with the human at the browser |
| H4 | Real shop, test drive | The human only |
| Drop | Real shop, timed run | The human only |

The fake shop is `bun scripts/snipe-fake-shop.ts`. It serves a loopback shop with a fake item, and it never takes money.

## Setup

Do this on the drop machine, macOS or Arch Linux. Placeholders: `<repo>` is the checkout folder, `<shop>` is a real shop name (not used until H4), `<item-url>`, `<drop-time>`, `<alert-target>`.

1. Get the branch.

   ```sh
   git clone --branch feature/drop_buy https://github.com/detailedghost/dg-ai.git <repo>
   ```

   An existing clone: run `git fetch origin feature/drop_buy`, then `git checkout feature/drop_buy` and `git pull`.

2. Install Bun 1.4.1. The repo pins it in `pkg/launcher/runtime.json`. Bun 1.4.0 or later runs the branch. Check with `bun --version`.
   - macOS: `brew install oven-sh/bun/bun`, or the Bun install script.
   - Arch Linux: install the `bun` or `bun-bin` package, or use the Bun install script.
3. Install the dependencies:

   ```sh
   cd <repo>
   bun install
   ```

4. Know the branch entry command. The installed `dg` is a release and has no `snipe`. Run the branch from `<repo>`:

   ```sh
   bun pkg/skills-cli/src/index.ts snipe --help
   ```

   Every `dg snipe` command below uses this entry. The installed `dg` stays for `dg agent`, `dg config`, `dg credentials` and `dg stash`. An agent allow rule of the form `Bash(dg snipe:*)` does not match this entry, so a tool question can show. The human answers it.
5. Browser: Chrome or Edge with the dg extension loaded and paired to the local dg. Run `dg install` to stage the extension. The human loads it with Load unpacked. Pairing needs no code.
6. Start a dg session in `<repo>`. The CLI picks the one session of the working folder, so run every branch command from `<repo>`:

   ```sh
   cd <repo>
   dg agent start
   ```

   Read the line on stderr. `Paired ...` means the extension adopted the session. If two sessions share the folder, pass `DG_SESSION_ID=<id>` (`dg agent start --print-session-id` prints it).
7. Desktop notice tool:
   - macOS: `osascript` ships with the system. Nothing to install.
   - Arch Linux: `sudo pacman -S libnotify` gives `notify-send`. The desktop session needs a notification daemon.
8. Check the setup:

   ```sh
   cd <repo>
   bun pkg/skills-cli/src/index.ts doctor snipe
   ```

   Expect `daemon`, `extension-installed` and `extension-paired` to pass, and `tool-notice` to name your tool. `skill-files` fails until `bun pkg/skills-cli/src/index.ts install --skills-only` runs; that is not a blocker for H1 to H3. `allow-rule` may warn; that is not a blocker either. Stop on a failed `daemon` or `extension-paired`, and ask the human.
9. Set the alert target, a phone target that belongs to the human:

   ```sh
   dg config set plugins.snipe.settings.alert_to <alert-target>
   ```

   The target has the form `+<handle>`, `+<handle>/<name>` or `#<group>`. The human must have this contact in dg phone already. Without it a timed run ends `alert-failed`.
10. Credentials. The agent sets none. If the real recipe signs in, the human stores the sign-in password at a terminal with a hidden prompt: `dg credentials set pw/<site>/<name>`. `<site>` is the registrable domain of the shop. `<name>` has lowercase letters, digits, dots, hyphens or underscores, such as `login`. Never a card. A recipe cannot fill a name, an address or a card from the credential store.
11. Shop accounts. Before the drop the human saves the name, the shipping address and the card in the shop account. The `review.ready` targets of the recipe check that the review page shows them. Each machine uses its own shop account. Two machines on one account share one cart, and quantity 2 stops both runs.

## H1: dry run on the fake shop

1. In a second terminal, start the fake shop and leave it running:

   ```sh
   cd <repo>
   bun scripts/snipe-fake-shop.ts
   ```

   It prints `fake shop on http://127.0.0.1:4173`. Flags: `--port <n>` (default 4173), `--release-in <seconds>`, `--list`, `--no-payment`, `--qty <n>`, `--no-confirmation`. `--recipe` prints the matching recipe and exits.
2. Save the recipe of the fake shop:

   ```sh
   cd <repo>
   F=$(dg stash -u fake-shop .json)
   bun scripts/snipe-fake-shop.ts --recipe > "$F"
   bun pkg/skills-cli/src/index.ts snipe recipe save "$F"
   ```

   Expect one JSON line with `"shop":"fake-shop"` and `"proven":false`.
3. Run the dry run. The browser asks the human about `127.0.0.1`. The human clicks Allow within 60 seconds. If you see `site-not-allowed`, ask again.

   ```sh
   bun pkg/skills-cli/src/index.ts snipe run fake-shop --item http://127.0.0.1:4173/item --ext --dry-run
   ```

   Pass: `"status":"dry-run-passed"`, and each step of the `item` page has `"result":"found"`.
4. Read the real replies. The tab of the dry run stays open. Run these three and keep the output:

   ```sh
   bun pkg/skills-cli/src/index.ts pw --ext count '#add-to-cart'
   bun pkg/skills-cli/src/index.ts pw --ext current
   bun pkg/skills-cli/src/index.ts pw --ext selection
   ```

   Pass: `count` prints a `### Result` line, then a line that ends `matches 1 element`, then a line that starts `1. <button`. `current` prints a `### Page` line, then `- Page URL: http://127.0.0.1:4173/item`, then a `- Page Title:` line. `selection` exits 0.
5. Time `count`. This runs the same call 20 times and prints the median in milliseconds. The second number is the same call with no daemon. It measures process start only:

   ```sh
   cd <repo>
   bun -e 'const run=(env)=>{const t=[];for(let i=0;i<20;i++){const s=performance.now();Bun.spawnSync(["bun","pkg/skills-cli/src/index.ts","pw","--ext","count","#add-to-cart"],{stdout:"ignore",stderr:"ignore",env});t.push(performance.now()-s)}t.sort((x,y)=>x-y);return Math.round((t[9]+t[10])/2)};const empty={...process.env,DG_HOME:require("node:os").tmpdir()+"/dg-empty-home"};console.log("count median ms",run(process.env),"process start median ms",run(empty))'
   ```

   Pass: the first number is 300 or less.

**Stop rule.** If the dry run fails, if a reply differs from the formats above, or if the median is above 300 ms, stop the sitting. Do not go on to H2. Report back with the output and the result JSON.

## H2: stop at review on the fake shop

Keep the fake shop from H1 running.

1. Run:

   ```sh
   cd <repo>
   bun pkg/skills-cli/src/index.ts snipe run fake-shop --item http://127.0.0.1:4173/item --ext --stop-at-review
   ```

2. Pass, all of these:
   - `"status":"at-review"` and `"reason":"stop-at-review"`, exit code 0.
   - The browser tab shows the review page of the fake shop, and the tab is still open.
   - The printed `total` equals the total on the page.
   - `curl -s http://127.0.0.1:4173/__state` shows `"orders":0`.
   - `"notice":"sent"` and `"alert":"sent"`. The human saw one desktop notice that starts `snipe fake-shop: at-review (stop-at-review)`, and got one phone text.
3. Repeat once with a tab that the human hands over. The human uses the extension popup to hand a tab that shows `http://127.0.0.1:4173/item` to the session. Run the same command. Note whether the run used that tab or opened a new one. The same pass rules hold.
4. Note the `startedAt` and `endedAt` of each run, in seconds apart.

Stop rule: any fail stops the sitting. Report back.

## H3: timed buy on the fake shop

1. Stop the fake shop. Start it again with a release in 3 minutes, then at once make the drop time:

   ```sh
   cd <repo>
   bun scripts/snipe-fake-shop.ts --release-in 180
   ```

   In another terminal, right after the start. Linux (GNU `date`):

   ```sh
   date -u -d '+3 minutes' +%Y-%m-%dT%H:%M:%SZ
   ```

   macOS (BSD `date`):

   ```sh
   date -u -v+3M +%Y-%m-%dT%H:%M:%SZ
   ```

   The output is `<drop-time>`. A run needs at least 120 seconds of lead.
2. Run the timed buy. The limit is above the fake total:

   ```sh
   cd <repo>
   bun pkg/skills-cli/src/index.ts snipe run fake-shop --item http://127.0.0.1:4173/item --ext --at <drop-time> --max-total 200
   ```

   The run prints `snipe: armed` and waits. The human may need to answer a browser question about 120 seconds before the time. Pass:
   - `"status":"bought"`, exit code 0, `"leadOk":true`.
   - One phone text for the armed alert and one for the result. One desktop notice for each alert.
   - `curl -s http://127.0.0.1:4173/__state` shows `"orders":1`.
3. Run the same command without `--at`. Pass: exit code 1 and the message `An order record exists for this item (bought, <date>). Check your orders in the shop. Pass --allow-repeat only when you want one more.` The shop gets no new order.
4. Stop the fake shop. Start it with no confirmation:

   ```sh
   cd <repo>
   bun scripts/snipe-fake-shop.ts --no-confirmation
   ```

5. Run with `--allow-repeat`. It waits about 30 seconds for a confirmation that never shows:

   ```sh
   cd <repo>
   bun pkg/skills-cli/src/index.ts snipe run fake-shop --item http://127.0.0.1:4173/item --ext --max-total 200 --allow-repeat
   ```

   Pass: `"status":"unknown"`, `"reason":"no-confirmation"`, exit code 4, one alert, and `curl -s http://127.0.0.1:4173/__state` shows `"orders":1`.
6. Note `at` and `firedAt` of step 2, in milliseconds apart.

Stop rule: any fail stops the sitting. Report back. Do not run H3 step 5 a second time.

### After H3: remove the fake-shop records

H1 to H3 ran in the real dg home, so they left the `fake-shop` recipe, its proof and its order records there. Remove them now. Stop the fake shop first. The command finds the folders through `resolveDgPaths`, as `dg snipe` does, and touches only the `fake-shop` records:

```sh
cd <repo>
bun -e 'import { rmSync } from "node:fs"; import { join } from "node:path"; import { resolveDgPaths } from "@dg/common/node/dg-paths"; import { updateState } from "./pkg/skills-cli/src/snipe/store"; const paths = resolveDgPaths({ env: process.env }); await updateState(paths, (state) => { delete state.proofs["fake-shop"]; state.orders = state.orders.filter((order) => !order.key.startsWith("fake-shop|")); }); rmSync(join(paths.dataDir, "snipe", "recipes", "fake-shop.json"), { force: true });'
bun pkg/skills-cli/src/index.ts snipe recipe show
```

Pass: `recipe show` prints `{"recipes":[]}` or no `fake-shop` entry. Records of another shop stay. If the sitting stops before H3 ends, run the same command before you report.

## H4: the real shop, the human only

You do not run these. The human types them. Tell the human the steps, then wait.

1. The human records the recipe for the real shop and saves it with `bun pkg/skills-cli/src/index.ts snipe recipe save <file>`. The recipe holds no secret and never goes into a repo. See `plugins/dg/skills/snipe/references/recipe.md`.
2. On an item that is in stock, the human runs `--dry-run`, then `--stop-at-review`:

   ```sh
   cd <repo>
   bun pkg/skills-cli/src/index.ts snipe run <shop> --item <item-url> --ext --dry-run
   bun pkg/skills-cli/src/index.ts snipe run <shop> --item <item-url> --ext --stop-at-review
   ```

3. The human compares the printed `total` with the order total on the page. The `review.ready` and quantity checks must pass. A `checkout-not-ready` or `quantity-not-one` reason means the account or the recipe needs a fix.
4. The human empties the cart.
5. The human repeats steps 2 to 4 on the day of the drop, at least 1 hour before the drop.

## The drop run, the human only

The human types the run in a terminal in `<repo>` and keeps the terminal open. A `dg daemon stop` or `dg daemon restart` ends the run.

```sh
cd <repo>
bun pkg/skills-cli/src/index.ts snipe run <shop> --item <item-url> --ext --at <drop-time> --max-total <amount>
```

- The `--at` time has an offset or `Z` and is at most 23 hours ahead. `<amount>` is the highest total, tax and shipping included. Without `--max-total` the run stops on the review page.
- For a list page, use `--item <list-url> --find "<name>"` in place of the item URL.
- The run prepares 120 seconds before the time. The human sits at the browser from 3 minutes before and clicks Allow on each browser question at about T-120 s. The run prints `snipe: armed` when it is ready. The agent never clicks Allow.
- Fallback: run with `--stop-at-review`. The human clicks Buy on the review page.
- After `bought` or `unknown`, do not run again for that item. The human checks the orders in the shop.
- A stop prints `status` and `reason`. See `docs/runbooks/snipe.md` for the fix of each one.

## Report back to the build session

Send these, as plain text. No personal data, no shop name, no phone handle.

- H1: the three reply texts (`count`, `current`, `selection`) from the fake shop, the two median numbers, and pass or fail.
- H2: pass or fail for each rule, the seconds from `startedAt` to `endedAt` for both runs, whether the handed-over tab was used, and whether the desktop notice showed on this OS (macOS `osascript` or Arch `notify-send`).
- H3: the `orders` value after each step, the `status` and `reason` of each run, the milliseconds from `at` to `firedAt`, and `leadOk`.
- H4 and the drop: only what the human chooses to share. Never a URL, a price or an account detail.
- Any failed step: the result JSON of the run, with the `item` field as printed, and the stderr lines that start `snipe:`.
