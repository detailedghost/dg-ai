# pw --ext refuses count and a framed PHI screenshot, and Revoke drops values approvals

Status: Accepted
Date: 2026-12-24
Topic: Skills

Related: this record replaces consequence L11 of [ADR 0074](0074-dg-snipe-runs-a-saved-shop-recipe-in-the-real-browser-and-buys-once-under-a-limi.md) ("`count` is not a page data verb"). It builds on [ADR 0035](0035-pw-ext-real-browser.md) and [ADR 0065](0065-site-and-web-mcp-prompts-offer-scope-and-remember-and-the-person-can-revoke.md).

## Context

- A site with the PHI flag, or in `pw.phi_sites`, refuses the page data verbs.
- `count` was not one of them. It returns up to 20 element names of 80 characters each, which is page text. A name locator can also answer yes or no about the text of a page.
- `screenshot` checked only the address of the tab. A visible frame of a PHI site was in the picture, while `snapshot` refuses that frame.
- Revoke and Revoke all removed the allowed sites but left the values approval (`pwExtValues:`), so `network --values` and `storage --values` kept working on a revoked site.
- A title can hold a patient name. `current`, `tabs`, the `### Page` line that ends most replies, a dialog read, and the element names in the replies of `click`, `fill`, `press`, `upload`, `pick`, `check`, `uncheck`, `type`, `keydown` and `keyup` still returned that text.

## Decision

- `count` is a page data verb. A PHI site refuses it with the same text as `snapshot`.
- Before the tab comes to the front, again right before the capture, and once more after it, the extension lists every frame of the tab, with no cap. When one frame is on a PHI site, the screenshot is refused and the image is dropped. The text names the site and says a frame shows it. A listing that fails, has no top frame, or holds an address that cannot be read refuses with a fixed text. A frame that is only not approved does not refuse the screenshot.
- On a PHI site the reply keeps the tab number and the origin, and hides the rest. The `### Page` line shows the origin and `(hidden: PHI site)` in place of the title. `tabs` lists `(hidden: PHI site)` in place of each title. A dialog read is refused as page data. The notice of a new dialog in another reply shows the type and the outcome, not the message or the default value. The page scripts of `click`, `fill`, `press`, `upload`, `pick`, `check`, `uncheck`, `type`, `keydown` and `keyup` get the fixed text and name an element by role only, such as `button (name hidden: PHI site)`. They list no option names.
- One check decides it for each reply: the config list, then the session flag. It runs at reply time, so a site flagged after the tab opened, and a tab that redirected onto a PHI site, are hidden too. A check that cannot be made hides the page. The person's own screens, the site popup and the approval question, keep the title.
- The session PHI flag is kept in `storage.local` as well as `storage.session`, per session and per group key, so an extension reload, an update or a restart does not lose it. A session end removes the session flags. A group flag lives while its tab group can come back: until the group is closed for good and no other live session holds its key, or until the daily sweep finds that no parked group and no live session holds its key. The sweep removes nothing when it cannot tell which keys are held, or when a storage read fails. The group key of a session is also kept in `storage.local` for the PHI check alone, so a session that took over a flagged group keeps the flag after a reload; it gives no site or grant back. Revoke and Revoke all keep the flag, because a flag only restricts.
- The daemon, Bun and native, reads `pw.phi_sites` from its own config.toml and merges it into each `pw --ext` request. The list that the caller sends can only add. A config that cannot be read, a folder that cannot be opened, a file in place of a folder, a link to nothing, or a merged list over 256 sites, refuses the request. The wire format does not change.
- Each request acts on the tab that was checked. The input, pointer, navigation and eval verbs get the tab id of the checked tab. Input, pointer and navigation check the allowed site again at that tab, in the last guard before the action.
- A browser error text, from the generic failure and from `go-back`, `go-forward`, `reload`, `tab-select` and `resize`, is replaced by a fixed text on a PHI page or when the PHI state cannot be read. The address before the action and the live address both count. A page script that throws names only the error on a PHI page. A role that the page made up prints as the tag name.
- A PHI flag on a site also counts for the same host with a dot at its end, and the other way around. The site approvals stay separate.
- Each request has one PHI gate, `PhiGate`. It takes the answer for the page once before a verb runs and keeps every address that the request uses: the tab, a frame, a row of `tabs`. `guardedInject` is the only way to a page. It adds the address of the page or frame that governs the injection and asks the gate right before the approval of the site and the live tab, so a flag that arrives in between runs nothing. This covers page scripts, the frame probes, real input steps and Web MCP calls. The handler asks the gate once more for every reply. A gate that shut stays shut for that request. The gate also knows if the person revoked the site of one of those addresses, or of an address that the request opens, since the request began. An approval that waits for its write is dropped the same way. That answer needs no wait, so it is the very last check before an injection and before a reply, for the site approval and the values approval. One test holds a row for each verb, flags the site after each check in turn, and fails when a later step runs or page text comes out.
- A request whose page or frame gets the PHI flag while it runs gets a fixed text in place of its reply. A request that moves the tab from a normal page to a PHI page keeps its reply: each page script compares its own address with the checked address before it reads, so the reply holds text of the normal page only, and a dropped reply would make an agent repeat a click that worked. A snapshot is dropped as a whole when one of its frames gets the flag while it runs; the next snapshot leaves that frame out.
- `dropAllSites` removes every values, unmask, iframe password and real-input approval. `dropSite` removes those of that site and its subdomains, with the same group key test as the site list. A revoke of a read-only grant does the same for its one session. An iframe approval counts by the site of the iframe. The values to mask stay, because they only restrict. At its end each revoke also turns off the sealed sign-in headers of [ADR 0051](0051-pw-ext-network.md) in each open agent tab whose site has no values approval now, and clears the requests that the page captured. A revoke does not reach each page: one can be slow, refuse the call, or be in the back-forward cache. So each revoke also starts a new capture epoch for the site and the group key. Each call to the network hook carries the epoch, and the page drops its captured requests and its sign-in headers when the epoch changed. The epoch is a hash that also covers the session, so a session that takes over a tab never gets what an earlier session captured. An extension restart starts new epochs too. The hook of an older build cannot do this, so its capture ends and the page asks for a reload. A revoke while the values question is open cancels its answer, when the revoke covers the group of that session. The dialog answer that the agent set, the recorded dialogs and the console entries follow the same epoch. The page also forgets that answer when it is hidden for the back-forward cache or frozen, so it cannot use the answer before the next call. The browser holds a script back while a page loads, so each action first waits for the page and then runs every check again. It then runs only in the document that it waited for, so a reload after the checks cannot hold it back past a revoke. When a reload destroys the document that it waits for, it waits for the next one. It does nothing when the page still loads after 15 seconds.
- One rule covers a revoke that comes while a request waits. `revoke-marks.ts` counts the revokes of each site and each Web MCP tool. A revoke marks at the click, removes the grants, removes the sites a second time, and marks again. Until that is done, the mark is set for each request, also for one that begins in between. A request takes its mark when it begins. The mark is read before each question, at each action on the page or the tab, at each write of an approval and at each reply, so an older answer or grant never writes over a revoke. The mark covers the time that a question is open, so an answer to a question from before the revoke admits nothing, and a newer request opens its own question. A tab that `new` or `open` made is closed when the revoke of its address comes before the tab is selected. Two actions wait inside the page: `pick` and a Web MCP call that still reads the tools. The click of a revoke marks them as canceled there, as a Stop does, so they start nothing more. A tool that already runs is not stopped. A tool revoke ends each running call that the revoke covers: those of the session, those of another session that use the grant which it shared, or those of every session when the person revokes a shared or a remembered grant itself.

## Consequences

- A `dg snipe` run on a PHI site is refused at its `selection` gate, so it never needed `count` there. A recipe that polls `count` on a PHI site now gets the PHI refusal, which the driver maps to the `phi-site` outcome. On a site the person flagged in the popup, `current` now answers with the origin and the hidden title, so the run stops with `phi-site` at its first `current` reply instead of waiting for the page address to change.
- The person who revokes a site must approve the values popup again on the next `--values` call. The same holds for an unmask, a password fill in an iframe and real input.
- The check and the capture are two steps. Each address that a frame loads between them is collected and checked too, and the image is dropped when one is a PHI site. A browser that cannot report frame loads gets no screenshot.
- An older CLI or extension keeps working: the daemon adds a `phiSites` member only when a list applies.
- A `getByText` or `getByLabel` target still answers yes or no about page text, and a refusal of the click says which. Refs come from `snapshot`, which a PHI site refuses, so an agent there acts with CSS selectors. Whether to refuse name locators on a PHI site is open. [ADR 0076](0076-pw-refuses-lookups-by-text-or-value-on-a-phi-site-in-ext-and-local-mode.md) closes it.
- `pick` no longer lists the options of a PHI page when none matches.
- Trusted input is refused on a PHI page, so it never names the element under a point there.
- Local mode is not changed here ([ADR 0076](0076-pw-refuses-lookups-by-text-or-value-on-a-phi-site-in-ext-and-local-mode.md) changes it). `tab-new`, `tab-select` and `tab-close` list every tab with its title and address, and driver errors can quote element text, on a `pw.phi_sites` site.
- `dg proto --ext` opens an address the agent gives and is not gated by the PHI check. It is not changed here.

## Diagram

```mermaid
flowchart LR
  A[screenshot request] --> B{frame on a PHI site?}
  B -- yes --> R[refuse, no capture]
  B -- no --> C[capture]
  C --> D{frame on a PHI site now?}
  D -- yes --> X[drop the image, refuse]
  D -- no --> O[return the image]
```

## Other options

- Return only the number from `count`. It still lets a name locator answer questions about page text, so we refuse the verb.
- Refuse a screenshot for every frame that is not approved. That is a product decision, so only a PHI frame refuses for now.
