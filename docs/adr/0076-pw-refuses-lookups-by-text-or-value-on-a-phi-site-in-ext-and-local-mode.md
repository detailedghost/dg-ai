# pw refuses lookups by text or value on a PHI site, in ext and local mode

Status: Accepted
Date: 2026-12-25
Topic: Skills

Amended 2026-12-25: local mode no longer loads a listed site, so its limits below are closed; see [ADR 0078](0078-dg-own-browser-does-not-open-a-site-from-the-phi-list.md).

Related: this record replaces the consequence of [ADR 0075](0075-pw-ext-refuses-count-and-a-framed-phi-screenshot-and-revoke-drops-values-approva.md) that says a `getByText` or `getByLabel` target still answers yes or no about page text, and the consequence that says local mode is not changed. It builds on [ADR 0035](0035-pw-ext-real-browser.md).

## Context

- A PHI page refuses the verbs that return page data, and hides names, titles and addresses in replies.
- A verb that takes a target could still test what the page holds. `getByText('Ali')` answered with a click or with "No element matches", so an agent could read a name one character at a time. A CSS value selector such as `input[value^='A12']` did the same. A `check` reply said if a box was already checked, a lost target and a repeated target gave a row count, and `pick` or `fill` on a select said if an option existed.
- `localstorage-delete` and the clears said if a key was there and how many keys went. `credential save` read a key of the page's own storage and said if it was there.
- In local mode a driver error quotes element text, for example the HTML of a strict mode violation. `tab-new`, `tab-select` and `tab-close` listed every tab with title and address, the `open` ping printed the title and address of the restored tab, and console lines logged on a listed page came out after a goto to another site.

## Decision

- One pure rule, `isPhiSafeTarget` in `@dg/common`, says if a target may be used on a PHI page. It is an allow list: a ref, `getByRole('role')` and `getByTestId('id')` with no options and with an optional `.first()`, `.last()` or `.nth(n)`, and CSS made of a tag, `#id`, `.class`, `:first-child`, `:last-child`, `:first-of-type`, `:last-of-type`, `:nth-child(n)`, `:nth-of-type(n)` and `[id|name|type|role|data-testid=value]` with the combinators space, `>`, `+`, `~` and a comma. Every other form is refused, so a form that the browser or Playwright adds later starts refused.
- `phiLookupRefusal` applies it to the targets of a verb. A verb that picks an option by its text is refused whatever its target. The refusal texts do not depend on the page.
- Ext mode: `refuseLookup` runs in `run` (tab verbs) and `moduleVerb` (module verbs) with the answer of the PHI gate that also tells the page script to hide. `click`, `fill`, `upload`, `hover`, `dblclick`, `drag` (both ends), `check` and `uncheck` take only a safe target. `hover`, `dblclick`, `drag`, `check` and `uncheck` take no getBy locator, so their refusal names refs and selectors only. `pick` is refused. Trusted input is refused when the top page or the frame is a PHI page, and tests pin it.
- Ext mode replies: a lost ref, no match and many matches share one text; `check` and `uncheck` do not say that a box was already in the wanted state or that the page did not let it change, and local mode does the same; `fill` into a select and `pick` refuse; the storage deletes and clears give no count and do not say if a key was there; `credential save` refuses the `local` and `session` sources. The input, pointer, storage, navigation and page handlers all get the PHI gate of the request ([ADR 0075](0075-pw-ext-refuses-count-and-a-framed-phi-screenshot-and-revoke-drops-values-approva.md)).
- Local mode: a verb spec lists its target positionals in `targets`, and `looksUpValue` for `select`. `dispatch` calls `lookupRefusal` before the handler when the current page is on a listed site. A test fails when a verb names a target positional that is not listed.
- Local mode: one answer, taken before the handler and again after it, decides the error, the console lines, the download notices and the dialog text. A driver error on such a page is `pw failed in the browser (details hidden: PHI site).` Each tab is also watched while the command runs, so a listed page that comes and goes counts too. A tab counts once the command took it with `ctx.page()` or it was current at a check.
- Local mode: `screenshot`, `pdf`, `snapshot` and `eval --filename` check the page after the read and before the file is written. A page that was on a listed site leaves no new file and does not touch an old one.
- Local mode: a target that searches by text or value gives one reply when the page turned listed while the command ran, so the reply does not say if the target was found.
- Local mode: `tab-list`, `tab-new`, `tab-select` and `tab-close` list the tab number and the origin, with `(hidden: PHI site)` in place of the title, as ext mode does. `tab-list` is no longer refused, so it loses `readsPage`. The `open` ping prints the origin only.
- `phiOrigin` in `pkg/skills-cli/src/pw/core/phi.ts` is the one local function that decides if a page is PHI, and `phiAddress` moves to `@dg/common` so both modes cut an address the same way. A later allowance for PHI use goes into these two decisions.
- A write to `config.toml` through dg refuses a change that removes a `pw.phi_sites` entry or narrows it to a smaller host, scheme or port. `phiSitesDropped` in `@dg/common` is the rule on the Bun side, `SiteKey.Covers` on the C# side, and both run where the file is written. Both writers hold `.config.lock` beside the file from the check to the write, and refuse when the old list cannot be told. The refusal says that the person edits `config.toml`, and the local refusal no longer tells the agent to remove the site. `dg config edit` and a hand edit are not guarded.
- `withoutTextDirective` removes tab, newline and carriage return and then cuts a `#:~:` text directive from each address that an agent gives to `open`, `new`, `goto` and `tab-new`. `mousemove`, `mousedown`, `mouseup` and `mousewheel` name no tag on a hidden page, `press Tab` does not say where the focus moved, `press Enter` and `type --submit` do not say if a form was sent, and `press`, `keydown`, `keyup` and `type` name no role for the focused element.
- `phiPageAddress` in `@dg/common` gives the address to test: the inner origin of a `blob:` or `filesystem:` address, the target of `view-source:`, and for a blank page the opener's address when it is known. The PHI decision of ext mode uses it. Local mode uses it for the address of a tab, but not for the opener of a blank page.
- The PHI decision of ext mode is one function, `phiRefusal`. `frameBlock`, `hidesPage` and the PHI gate of each request call it.
- The C# daemon needs no change. It checks the size of `target`, builds the step label for the person from the agent's own string and forwards the request. The extension decides.

## Consequences

- An agent on a PHI page acts with a ref, `getByRole`, `getByTestId` or a structural CSS selector. Refs come from `snapshot`, which a PHI page refuses, so in practice the agent uses `#id`, `.class`, tags, `:nth-child` and the five attributes. It cannot click a button by its label there. If a page has no stable ids, classes or test ids, the agent has no way to act on it. This is accepted.
- A structural target can still tell if an element exists, if it is unique, if it is disabled and, in local mode, how long Playwright waited. That is page structure, not text or value. An id or a class that holds a patient value, or a repeated row that is a record, still leaks through it. Refusing all but refs would close this and would leave an agent with no way to act. Whether to do that is open.
- `check` and `uncheck` on a PHI page do not report what the box was.
- Local `check` and `uncheck` on a listed page first wait until the box can be clicked, whatever its state. A box that is already in the wanted state but cannot be clicked fails there, so neither the reply nor the wait tells the state.
- A box that opens a dialog, a file chooser or a download only when it changes told the state too. On a listed page local `check` and `uncheck` dismiss each dialog that they open, as ext mode does, and leave all three out of the reply. An agent cannot accept such a dialog there. A file chooser that was open before the command stays. A download that begins during the command is canceled from any address, leaves no file and is never reported. A dialog that was open before the command refuses it. The reply names no page and holds no snapshot, so it is the same in both cases. The next command shows a tab that the click opened, or a page that it moved to. So does a dialog that the page opens after the command ended. A dialog in a new tab on a site that is not listed stays open.
- `fill` into a select and `pick` do not work on a PHI page.
- `credential save` from page storage does not work on a PHI page. Cookie and header sources still do.
- The list in `config.toml` guards against an agent that uses dg. A program with the person's own file rights can still edit the file, start a local-mode daemon with another `XDG_CONFIG_HOME`, or run `dg config edit` with its own `EDITOR`.
- A structural target also works as a text test through the site's own search field: the agent fills the field with a name and tests `.result:nth-child(1)`. This is more than "an element exists".
- Local mode checks the address of the current page only. A blank popup counts by the page that opened it, by the address of that page when the popup opened and by its address now, also after it moved or closed. A listed frame, `route`, a download that ends after a move, console lines that wait for the next reply, `cookie-get` from another tab and `run-code` are open. The title that the browser reports while a page moves can hold the loading address. This is under review.
- After `press Tab` the focus still moved, so a later `type` that works or fails, or a later `press Enter`, can still tell what took the focus. The text of `press Tab` is clean, but a loop of `press Tab` and `type` gives a different pattern for each radio answer, so the earlier fix of finding 12 does not close this through `type`. It stays a known limit.
- `tracing-*`, `video-*` and `state-save` in local mode still write page content to files without a PHI check. `dg proto --ext` and the demo recorder are not changed here.

## Diagram

```mermaid
flowchart LR
  A[verb with a target] --> B{page on a PHI site?}
  B -- no --> R[run as before]
  B -- yes --> C{isPhiSafeTarget?}
  C -- no --> X[one fixed refusal, nothing ran]
  C -- yes --> D[run, replies hide state and counts]
```

## Other options

- Refuse every target but a ref. It closes the structure oracle and leaves an agent with no way to act, because a PHI page refuses `snapshot`.
- A deny list of attribute operators and locator names. It misses `:checked`, `:has()`, `>>`, `xpath=` and every form that is added later.
- Check inside each page script. There are three scripts and a local driver, so each copy can drift. One rule at the gate is shorter.
