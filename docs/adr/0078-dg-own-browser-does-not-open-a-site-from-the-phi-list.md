# dg's own browser does not open a site from the PHI list

Status: Accepted
Date: 2026-12-25
Topic: Skills

Related: this record narrows the "local mode" limits of [ADR 0076](0076-pw-refuses-lookups-by-text-or-value-on-a-phi-site-in-ext-and-local-mode.md). Findings 1, 3, 4, 5, 6, 7, 9, 10 and 11 of the security review of that change came from one cause: a listed page could load in local mode, so every verb that touches a page had to be checked.

## Context

- The security review of 3f2651a6b found paths past both layers: a trailing dot, a host that joins the list while the browser runs, a proxy, the demo browsers, an open dialog, a running trace and an old daemon. This record states what each layer does and does not do after those fixes.
- In local mode a Playwright browser that dg starts could load a listed site. Each path to its content needed its own check: `route`, frames, `blob:` pages, moves during a read, downloads, console lines, cookies, `run-code` and `network`.
- The review found a hole in most of those checks, and a new browser feature would add another.
- The decision of the person: a listed site is blocked in dg's own browser by default, and a later step lets the person allow one site in the extension popup.

## Decision

- A listed host and its subdomains do not load in a browser that dg starts, on any scheme and any port. A list entry with a scheme or a port blocks the whole host here. Cookies do not follow ports, and a second port of the same host can serve the same session. The browsers are dg's own pw browser, the Windows browser of `open --windows`, the browsers of `dg demo` (`--verify` and the recorder), the `dg verify` capture browser and the `ssms` browser.
- The launch flag is the block. The route and the guard are help. The Playwright route does not see a redirect, a SharedWorker request or a Worker WebSocket, and the guard cuts a tab after it has loaded. A claim that the route or the guard alone stops a path is wrong, and the tests do not make it.
- One decision, one function. `phiOrigin` in `pkg/skills-cli/src/pw/core/phi.ts` decides for an address, using `phiHostListed` and `phiPageAddress` from `@dg/common`. `phiHostRules` in `@dg/common` turns the same list into the flag, and `phiBlock` in `pkg/skills-cli/src/utils/phi-block.ts` adds the proxy skips. `phiSpellings` in `@dg/common` lists the host strings a browser can send for a host (the dotted name, the IPv4-mapped IPv6 form), and the skips and the probe both read it. Every launcher takes the flag and the environment from `phiBlock`.
- Layer 1: Chromium, Chrome and Edge start with `--host-resolver-rules` that maps each listed host and `*.host` to `~NOTFOUND`, also with a trailing dot (`host.`, `*.host.`), an IPv6 literal without brackets, and an IPv4 address in its IPv4-mapped IPv6 form. An entry that is itself an IPv4-mapped IPv6 address is listed under its IPv4 form (`canonicalHost`), so both spellings are blocked and the entry is never missing from its own launch list. It stops every request that needs a name lookup: pages, frames, popups, redirects, fetch, workers, WebSockets and WebRTC STUN lookups. It does not stop a page that the HTTP cache serves, a service worker's answer, or a request through a proxy.
- Layer 2: `installPhiGuard` in `pkg/skills-cli/src/pw/core/phi-guard.ts` adds a context route that aborts every request to a listed host before the cache or a service worker can answer, a context WebSocket route that closes the socket, and a guard that blanks or closes every tab or frame that shows a listed or browser-internal page (`chrome:`, `about:` but `blank`, not the new tab page that the person opened). The cut dismisses an open dialog first (it accepts a `beforeunload` prompt), bounds the move to `about:blank`, and falls back to a new tab and closing the old one. It drops the console lines, notices and file chooser of a page it cuts. The routes exist only while the list is not empty, because Playwright turns the HTTP cache off while a route exists, and a failed route is tried again at the next enforce. The guard runs when it starts, on each `framenavigated`, before each daemon request and every second.
- The flag is read once at launch. A read of `config.toml` that fails while the browser runs (a typo, a missing bracket, a deleted file) keeps the last list for the guard and is recorded. While the last read failed, `dispatch` refuses every verb but `close` and names the config error, even when the last good list is empty; a verb that is running when the read fails returns the same error and no data; the daemon ping returns it too; and a running trace and video are discarded. Open tabs stay as they are: dg cannot tell what the new list holds. The session keeps the hosts the flag holds (`launchSites`; the Windows record holds them and `validateSpec` in the daemon keeps them, and a record without them counts as an empty launch list). When the live list holds a host that they do not cover (`phiHostsMissing`), the daemon refuses every verb but `close` and says to close and open the browser again. The guard keeps cutting open listed tabs, `events.purgeDownloads` and the download check cancel a download whose final address is listed and delete a file that was saved, and a running trace and video are stopped and deleted. A request that a page already in the browser sends to the new host is not stopped. `dispatch` reads the list again after the handler ends and, when a host joined that the browser has no block for, drops the reply and returns the stale error. The error names each file that the verb saved in the output directory, so the person can delete it. A file saved outside that directory is not named; no verb writes there.
- A proxy takes name lookup away from the flag. A proxy from the environment (`http_proxy`, `https_proxy`, `all_proxy`, `ftp_proxy`, `socks_server`, `auto_proxy`, in any letter case) gets every listed host and `.host` in `no_proxy` for the browser (`phiLaunchEnv`), and `--proxy-bypass-list` is not used because it does nothing without `--proxy-server`. After each start `proveBlock` loads `dg-probe-<id>.<host>` and the exact host (the literal for an IP host) over http and https with no credentials and requires a name error for each. The exact host and an IP host are loaded on port 5, which Chromium allows and no web server uses: a PAC file or proxy that takes the request asks its proxy for a closed port and never for a page, and nothing is sent while the block works. The probe also loads the dotted names and, for an IPv4 host, its mapped IPv6 form. The flag carries one more rule, `MAP dg-flag-canary.invalid 127.0.0.1:1`, and the canary name is in `no_proxy`; the probe loads it and fails the start when it still gets a name error, which means the browser ran without the flag or ignored it. It keys a failure by the first address of the redirect chain, so a host with preloaded HSTS (an internal `http` to `https` redirect) is judged by its name error. Any other answer fails the start with a text that names a proxy. No refusal text tells anyone to empty, change or edit the list. dg bypasses and proves an environment proxy. It detects a system proxy, a PAC file or another setting only through the probe, and it cannot bypass them. A PAC file that names only the exact host is found by the exact-host probe; one that matches on the port or the path is not. The Windows browser is probed the same way through its CDP context; not tested on Windows. With an empty list there is no flag, no `no_proxy` and no probe.
- The pw daemon writes `GUARD_VERSION` into its session record. The CLI (`forward` and the state verbs) refuses every verb but `close` for a record without it while the list is not empty or cannot be read.
- `dg demo --verify`, the recorder, `dg verify` and `ssms` use the same `phiBlock`. `recordTour` refuses a plan whose start address or navigate step is listed. The recorder and the Windows demo browser drop listed cookies and origins from the state they seed. A persistent profile can hold a response that was cached before the site was listed, and a cache hit needs no name lookup. While the list is not empty, pw, the recorder and `ssms` start a persistent browser with `--disk-cache-dir` set to a new empty temporary directory (`freshCache`) and delete it at close or after a failed start. The profile is not touched, so a profile that the person names with `--profile` keeps its data. With the Playwright headless shell the flag moves only the HTTP cache (`Cache_Data`); the code cache and the shared dictionaries stay in the profile but cannot answer without a response. A service worker that the profile stored for a listed origin answers without a lookup; in pw the guard cuts the page it shows (tested), and the recorder and `ssms`, which have no guard, still delete the service worker stores of their profile at each start (`forgetStoredPages`). Service worker and Cache Storage data of an origin that is not listed are that origin's own data and are not covered. `dg demo player` reads the list from `config.toml` in the command layer, ignores a list or a `profile` in the job (a job could name any directory and have its stored pages deleted), re-reads the list once a second during the recording, and stops the run and keeps no video when a host joins that the launch list does not cover or the read fails, and `phiSites` is a required member of the job, `start`, `buildStartArgs`, `startWindowsBrowser`, `DispatchOptions` and `Ctx`. `phiPlanRefusal` also checks the setup steps, resolves each address against the one before it, refuses a page of the browser itself and an address it cannot read, and runs in `runVerify`, so `--verify --ext` has it too. The `dg verify` capture route aborts a listed address and a listed redirect target, because `route.fetch` sends the request from dg and not from the browser. The raw CDP browsers (`launchCdpBrowser`, the extension demo check) get the flag and the skips and run the same probe over their CDP connection (`proveBlockCdp`).
- `goto` and `tab-new` refuse a listed address, a browser-internal address and the new tab page (`chrome://newtab`, `chrome://new-tab-page`, `chrome-untrusted://new-tab-page`, the `edge:` and similar forms, with a `view-source:` prefix) before the browser runs. A new tab page that the person opened stays open, and while the list is not empty `dispatch` gives no snapshot, title, address, text lookup or read of it, before or after a verb (`hiddenPage`). The reply names the site and shows no page data; no refusal text promises an allowance. A trace or a video that runs when a new tab page opens is stopped and deleted at once (the guard tells the session), and `tracing-start` and `video-start` are refused while one is open. Edge serves its new tab page from `https://ntp.msn.com` (Microsoft documents that host for the enterprise new tab page); `isNewTab` matches it by parsed host. The exact path is not confirmed and not needed, and it was not run against Edge. A blocked request from a page adds a notice to the next reply.
- The browser that dg starts for Windows Chrome gets the same flag in `buildStartArgs`. This part has no test on Windows.
- `attach`, Firefox and WebKit cannot be guarded. They refuse to start while the list is not empty, and every verb in a running one is refused when the list grows.
- `run-code` is refused while the list is not empty.
- `cookie-list`, `cookie-get`, `state-save` and `state-load` leave out a cookie that a listed host sends or sets (`phiCookieDomainListed`) and each stored origin of a listed host.
- An agent `route` is wrapped, so a request to a listed host goes on to the abort and never gets a mock.
- The checks of ADR 0076 stay as a second layer in `dispatch`.
- A later allowance goes into `phiOrigin`, the flag, `launchSites` and the probe together, through a relaunch of the browser.

## Consequences

- In local mode a person cannot sign in to a listed site. Use `--ext`.
- A listed host stays blocked for the life of a browser that was started with the flag, even when the entry leaves the list. Layer 2 follows the list at once. The flag needs a restart, so an allowance for a running browser needs a relaunch that builds the whole block again.
- A listed site that a person opened in a dg profile before keeps its cookies on disk. No verb that reads cookies shows them.
- A bare IP address or a second DNS name of a listed host is another name and loads. No cookie of the site goes with it.
- A person on a system proxy or a PAC file cannot start a dg browser while the list is not empty. A person with an environment proxy keeps it for every other host. A person with an empty list is not changed.
- Open: the cookie of a parent domain (`Domain=.clinic.example`) of a listed host (`ehr.clinic.example`) goes with a request to a sibling host. `network --request-headers`, `eval document.cookie` and a trace show it, and the token opens the site outside the browser. The person decides between removing such cookies when the guard starts and hiding the headers and refusing tracing.
- Open: `pw open --windows` (the default on WSL when Windows Chrome or Edge exists) runs a persistent profile on a Windows path. It has no fresh cache directory, so a response that this profile cached before the site was listed can answer a SharedWorker. The guard does not cut that read. Not fixed here.
- Not proven: the fresh cache directory on Chrome, Edge, macOS and headed Chromium (it is proven only on the Playwright headless shell), the new tab page of Edge, a probe on a real PAC that matches the port or path, preconnect, dns-prefetch and WebTransport (the control did not reach the listed server in either build, so no probe can tell), a headed browser, Windows, HTTPS, QUIC, the new tab page with a tile of a listed site (the test proves no snapshot, title or address, not the tile text), extensions in a profile, a preloaded HSTS name that a proxy answers.
- The `ssms` browser opens one fixed address, and `ssms` refuses to start when `messages.google.com` is listed. It and the extension demo check run the probe over raw CDP.
- A file that a verb saved before the stale-list error stays in the output directory; the error names it.
- `pw-code` is gone in local mode for a person who has a list. Ask for `--ext` verbs instead.
- Headless Chromium cannot show a restored session. A restored tab is covered by the guard that runs at start, and was tested as a tab that is open when the guard starts.
- The review items that stay: a person with the file rights can edit `config.toml` and the session record; `dg proto` runs through the `dg verify` capture browser.

## Start paths

Every row takes the flag and the skips from `phiBlock`, and reads `phiSites` as a required value.

| Path | Probe | Guard | Plan check | Stored pages |
| --- | --- | --- | --- | --- |
| pw local (`openSession`) | yes | yes | no | fresh cache directory for a persistent profile; the guard cuts a service worker page |
| pw `open --windows` | yes | yes | no | guard only (open: no fresh cache directory) |
| pw `attach`, Firefox, WebKit | refused while the list is not empty | no | no | no |
| demo recorder, local | yes | no | yes | fresh cache directory; service worker stores deleted at start |
| demo recorder, Windows | yes | no | yes | new CDP context |
| `dg demo --verify` | yes | no | yes | fresh context |
| `dg demo --verify --ext` (raw CDP) | yes (raw CDP) | no | yes | temp profile |
| `dg verify` and `dg proto` capture | yes | route aborts non-loopback and listed | no | fresh contexts |
| `ssms` (raw CDP) | yes (raw CDP) | no | no | fresh cache directory; service worker stores deleted at start |

Spellings of a host that the flag, `no_proxy` and the probe cover: the name, `host.`, `*.host`, `*.host.`, upper case, IDN, an IPv4 address in dotted, octal, hex or decimal form (Chromium canonicalizes them), its mapped IPv6 form, and an IPv6 literal in any case or expansion. `host..` is an invalid address.

## Diagram

```mermaid
flowchart TD
  A[request to a listed host] --> C{launch flag: name block}
  C -- NOTFOUND --> X[blocked]
  C -- cache, service worker, proxy, host added after launch --> B{route}
  B -- direct request --> X
  B -- redirect, SharedWorker, Worker WebSocket --> L[loads: only the flag stops it]
  L --> S[stale list: every verb but close is refused]
  D[tab or frame shows a listed page] --> E[framenavigated or enforce]
  E --> F[dismiss dialog, blank or close the tab, drop its console lines]
```

## Other options

- Fix each path of the review one by one (option B in the review notes). It is 300 to 450 lines and each new browser feature needs another check.
- The flag alone. A cached page and a service worker still load, as the test shows.
- A local filtering proxy. It keeps the list live, and it breaks networks that need their own proxy.
