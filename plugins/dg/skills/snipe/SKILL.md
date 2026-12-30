---
name: snipe
description: 'Buy an item at a timed drop in your real browser from a saved shop recipe, under a price limit: /dg:snipe <shop> --item <url> [--at <time>] [--max-total <amount>].'
allowed-tools: Bash(dg snipe:*)
---

# Skill: snipe

Buy one item at a drop from a saved recipe. A human walks the shop once. The run then uses no AI. This skill always drives the real browser, so every `dg snipe run` call carries `--ext`. Nothing here names a real shop, item or price.

A recipe with `direct` goes to Shop Pay and stops at the review page: the human clicks Pay. Read `references/shop-pay.md` for it.

First run: the block installs the CLI when it is missing. It prints an upgrade hint when the CLI is too old. Each Bash call works alone:

```bash
dg snipe --help >/dev/null 2>&1 ||
  "${DG_HOME:-$HOME/.local}/bin/dg" snipe --help >/dev/null 2>&1 ||
  { { dg --version >/dev/null 2>&1 || "${DG_HOME:-$HOME/.local}/bin/dg" --version >/dev/null 2>&1; } && echo "run dg upgrade"; } ||
  curl -fsSL https://github.com/detailedghost/dg-ai/releases/latest/download/bootstrap.sh | sh -s -- --cli-only
```

Call `dg` in every later step. If `dg` alone does not answer, also after the bootstrap, call `${DG_HOME:-$HOME/.local}/bin/dg` instead. If the block prints "run dg upgrade", run `dg upgrade`, then run the step again.

If a step fails, run dg doctor snipe pw.

## Usage

**Usage:** `/dg:snipe <shop> --item <url> [--at <time>] [--max-total <amount>] [--dry-run|--stop-at-review] [--allow-repeat]`

**Usage:** `/dg:snipe <shop> --item <list-url> --find <name> [--at <time>] [--max-total <amount>]`

**Usage:** `/dg:snipe record <shop>`

## Flags

| Flag | Short | Effect | Default |
|---|---|---|---|
| `--item` | none | The item page URL, on a site of the recipe. With `direct` it names one `?variant=<id>`. Required. | none |
| `--at` | none | Start time with an offset or `Z`, at most 23 hours ahead. | run now |
| `--max-total` | none | Highest order total, tax and shipping included. | none: stop on the review page |
| `--dry-run` | none | Count the targets of the first page. Changes nothing. | off |
| `--stop-at-review` | none | Run the whole flow and stop before the buy click. | off |
| `--allow-repeat` | none | Skip the order record check for one more order. | off |
| `--find` | none | Treat `--item` as a list page and click the link with this name. An exact name wins; else the first link that contains it. Not with `direct`. | off |
| `--ext` | none | Drive the real browser. Required on `run`. | off |

The allow rule of this skill covers only `dg snipe`. `dg bg run`, `dg pw` and `dg credentials` are under their own allow rules, which this skill does not name. `dg pw-code` is never used.

## Record

Read `references/recipe.md`, or `references/shop-pay.md` for Shop Pay. Read `robots.txt` and the terms page of each site and store what they say about bots in `terms`. The human does each action in the page. The agent only reads with `dg pw --ext snapshot`, `count` and `current`. Save with `dg snipe recipe save <file>`. List with `dg snipe recipe show`.

## Test drive

1. Run `dg snipe run <shop> --item <url> --ext --dry-run`. It proves nothing alone.
2. Run `dg snipe run <shop> --item <url> --ext --stop-at-review` on a normal item. Only `--stop-at-review` proves a recipe. A changed recipe needs it again.
3. Show the printed `total`. Ask the human to confirm that it equals the order total on the review page. If it differs, repair the total target before any buy run.
4. Tell the human to empty the cart. A `--stop-at-review` run leaves the item in the cart, and a live run adds one more, so quantity 2 stops it. Wait for the human to confirm that the cart is empty before any live purchase run.

## Run

Read `references/run.md`.

- An untimed run: start it in the foreground.
- A timed run: start it with `dg bg run`, so the wait does not hold the agent turn.
- Read the result JSON. Relay `status` and `reason` word for word.
- Show the human the lines of `useNotice` before the first run of a recipe (`dg snipe recipe show <shop>` has them) and with each result. The notice blocks nothing. Never say that a site allows bots.
- On `pay-by-hand`, say at once: the order is NOT placed, the total, and that the human must check the item and the total on the page and then click Pay. Never click it.

## Gates

- Start no live purchase run after a test drive until the human has confirmed in this conversation that the cart is empty.
- Pass `--max-total` only with an amount that the human gave in this conversation for this run. Never choose, round up or raise it.
- Pass `--allow-repeat` only when the human asked in this conversation for one more order of that item.
- After `pay-by-hand`, start no run for that item again before the human says that they did not pay.
- After `bought` or `unknown`, never start a run for that item again. Tell the human to check the orders in the shop.
- After a stop, relay the reason. Start one new run only when the human says so. Never retry in a loop.
- Never answer a bot check, a queue or a rate limit page. Never use `--trusted`, `eval`, `fetch` or `dg pw-code` to get past a stop.
- Never type, read or store a password, a card number or a code. Never put one in a recipe, a file or a command.
- Change a recipe only with `dg snipe recipe save`. Never edit the recipe store or the state file.

## Tab facts

- The page stays open while the dg session lives, and for 60 minutes after the last activity in the tab group.
- A tab that the human handed over from the extension popup stays open after that.
- In a timed run that starts more than 60 minutes before the time, the tab group closes during the wait. The run opens a new tab 120 s before the time. A handed-over tab is then no longer the tab of the run.
- The browser asks the human about each new site. The agent never answers.

## On failure

Relay the printed message as it is. The runbook at `docs/runbooks/snipe.md` lists each refusal and each stop reason with its fix.
