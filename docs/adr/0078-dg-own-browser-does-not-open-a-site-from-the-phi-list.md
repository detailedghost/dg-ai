# dg's own browser does not open a site from the PHI list

Status: Accepted
Date: 2026-12-25
Topic: Skills

Related: this record narrows the "local mode" limits of [ADR 0076](0076-pw-refuses-lookups-by-text-or-value-on-a-phi-site-in-ext-and-local-mode.md). Findings 1, 3, 4, 5, 6, 7, 9, 10 and 11 of the security review of that change came from one cause: a listed page could load in local mode, so every verb that touches a page had to be checked.

## Context

- In local mode a Playwright browser that dg starts could load a listed site. Each path to its content needed its own check: `route`, frames, `blob:` pages, moves during a read, downloads, console lines, cookies, `run-code` and `network`.
- The review found a hole in most of those checks, and a new browser feature would add another.
- The decision of the person: a listed site is blocked in dg's own browser by default, and a later step lets the person allow one site in the extension popup.

## Decision

- A listed host and its subdomains do not load in a browser that dg starts, on any scheme and any port. A list entry with a scheme or a port blocks the whole host here. Cookies do not follow ports, and a second port of the same host can serve the same session.
- Two layers, one decision. `phiOrigin` in `pkg/skills-cli/src/pw/core/phi.ts` decides for an address, using `phiHostListed` and `phiPageAddress` from `@dg/common`. `phiHostRules` in `@dg/common` turns the same list into the flag.
- Layer 1: Chromium, Chrome and Edge start with `--host-resolver-rules` that maps each listed host and `*.host` to `~NOTFOUND`. It stops every request that needs a name lookup: pages, frames, popups, redirects, fetch, workers and WebSockets. It does not stop a page that the HTTP cache serves, a service worker's answer, or a request through a proxy.
- Layer 2: `installPhiGuard` in `pkg/skills-cli/src/pw/core/phi-guard.ts` adds a context route that aborts every request to a listed host before the cache, a context WebSocket route that closes the socket, and a guard that blanks or closes every tab or frame that shows a listed or browser-internal page (`chrome:`, `about:` but `blank`). It drops the console lines, notices, dialog and file chooser of a page it cuts. The routes exist only while the list is not empty, because Playwright turns the HTTP cache off while a route exists. The guard runs when it starts, on each `framenavigated`, before each daemon request and every second, so a new entry takes effect within a second and an open listed tab is cut off.
- The flag alone fails on a cached page and on a service worker's answer. The route and guard alone fail on nothing in the tested set, but they are the only layer when the browser was started without the entry, for example a host that joins the list later. The tests run every path with no block, with each layer alone and with both, in a real Chromium.
- `goto` and `tab-new` refuse a listed or browser-internal address before the browser runs. The reply names the site, says that the person can allow it and shows no page data. A blocked request from a page adds a notice to the next reply.
- The browser that dg starts for Windows Chrome gets the same flag in `buildStartArgs`. This part has no test on Windows.
- `attach`, Firefox and WebKit cannot be guarded: dg cannot set the flag, and the guard would change the person's own tabs. They refuse to start while the list is not empty, and every verb in a running one is refused when the list grows.
- `run-code` is refused while the list is not empty. Its `page` holds the cookies of a listed site and `page.request` sends requests from dg itself, outside the browser.
- `cookie-list`, `cookie-get`, `state-save` and `state-load` leave out a cookie that a listed host sends or sets (`phiCookieDomainListed`) and each stored origin of a listed host.
- An agent `route` is wrapped, so a request to a listed host goes on to the abort and never gets a mock.
- The checks of ADR 0076 stay as a second layer in `dispatch`. The cross-tab refusal of `cookie-list` goes: the cookie filter replaces it.
- `serviceWorkers: "block"` is not used. The guard stops a service worker's answer for a listed origin, and a test shows it.
- A later allowance goes into `phiOrigin` and the flag together. See the step 2 design in the PR text.

## Consequences

- In local mode a person cannot sign in to a listed site. Use `--ext`, or allow the site when the popup question exists.
- A listed host stays blocked for the life of a browser that was started with the flag, even when the entry leaves the list. Layer 2 follows the list at once. The flag needs a restart, so an allowance for a running browser needs a relaunch.
- A listed site that a person opened in a dg profile before keeps its cookies on disk. No verb shows them.
- A site that the guard cuts leaves a blank tab or a closed tab, and the next reply carries the notice.
- A system proxy, `HTTP_PROXY` and `--proxy-server` should skip layer 1, because the browser then never resolves the name. This is inferred from the Chromium switch docs and not tested. The route in layer 2 sees the request before the proxy.
- `pw-code` is gone in local mode for a person who has a list. Ask for `--ext` verbs instead.
- Headless Chromium cannot show a restored session. A restored tab is covered by the guard that runs at start, and was tested as a tab that is open when the guard starts.
- The review items that stay: a person with the file rights can edit `config.toml`; `dg config set` can still empty the list (finding 2); `dg proto` and the demo recorder are not covered.

## Diagram

```mermaid
flowchart TD
  A[request to a listed host] --> B{layer 2 route}
  B -- abort --> X[blocked, notice in the next reply]
  B -- no route --> C{layer 1 flag}
  C -- NOTFOUND --> X
  D[tab or frame shows a listed page] --> E[framenavigated or enforce]
  E --> F[blank or close the tab, drop its console lines]
```

## Other options

- Fix each path of the review one by one (option B in the review notes). It is 300 to 450 lines and each new browser feature needs another check.
- The flag alone. A cached page and a service worker still load, as the test shows.
- A local filtering proxy. It keeps the list live, and it breaks networks that need their own proxy.
