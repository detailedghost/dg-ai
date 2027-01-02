# Browser mode

`dg pw` runs each call in the human's real browser (`ext`) or in a Playwright browser that dg starts (`local`). The default is `auto`.

## Order of choice

First match wins:

1. A local-only verb runs local.
2. `--local` runs local. `--ext` runs ext. `--ext` with a local-only verb exits 2 with `pw <verb> runs only in local mode`. A call with `--headless` runs local in every mode, and `--ext` with it exits 2.
3. `DG_PW_MODE=ext` or `DG_PW_MODE=local`. `DG_PW_MODE=auto` forces nothing. Any other value stops the call with `DG_PW_MODE must be ext, local or auto`. `DG_BROWSER` is the browser executable path; a mode word in it stops the call with `dg: DG_BROWSER is the browser executable path, not a pw mode. Next: set DG_PW_MODE=<word>.`
4. `pw.mode` in `config.toml`: `ext`, `local` or `auto` (default).
5. `auto`: ext when the extension is paired and connected and the call fits it, else local with no error.

A call fits the extension when its verb has an ext verb, it has no options and no session, and the positional count matches. `type --submit` is the one option that fits. The pw name maps to the ext name: `goto` to `open`, `tab-list` to `tabs`, `tab-new` to `new`, `tab-close` to `close`. With `--ext` the list verb is `tabs`; `dg pw --ext tab-list` is an unknown verb.

`pw select`, `close`, `tab-select`, `upload` and `tab-close <index>` stay local in auto mode: their pw meaning (option, browser session, tab index, local path) differs from the ext verb of the same name. Use the ext verb with `--ext`, for example `dg pw --ext select <tabId>`.

## Local-only verbs

| Verb | Why it stays local |
|---|---|
| `route`, `unroute`, `route-list` | Request mocking uses Playwright interception. The extension cannot intercept or fulfill requests of the real profile |
| `network-state-set` | Offline and throttle emulation set a Playwright context state |
| `state-save`, `state-load` | They write or read a full cookie jar and storage in a plain file, which would copy the sign-ins of the real profile |
| `delete-data` | It wipes cookies and storage of a profile, which the extension never does in the real profile |
| `cookie-set`, `cookie-delete`, `cookie-clear` | Cookie writes in the real profile are refused; local cookies belong to a throwaway profile |
| `video-start`, `video-stop`, `video-chapter` | Recording uses the Playwright context recorder |
| `tracing-start`, `tracing-stop` | Tracing uses the Playwright tracer |
| `pdf` | It uses `page.pdf()` of Playwright |
| `install-browser` | It downloads Playwright's Chromium |
| `kill-all` | It stops local pw daemons and sessions |
| `attach` | It connects to a browser over CDP, a local engine. It is refused while `pw.phi_sites` lists a site |

Firefox, WebKit, headless runs and CI need local mode too. CI and recorded fixtures use `--local`.

## A site on the PHI list in dg's own browser

A site in `pw.phi_sites` does not open in a browser that dg starts. When you run `goto` or `tab-new` for one, dg asks the person in the DeeGee extension popup if the extension is connected. You cannot answer, prefill or hurry that question. A page cannot cause it: only `goto` and `tab-new` ask.

- Allow lets every agent that uses this browser session read that site until the browser closes or the person clicks Stop. It restarts the browser and closes the open tabs of every agent in it, so run `tab-list` after it.
- A No, a closed popup or a timeout means the site stays blocked. Do not ask again at once: the person is not asked again for 10 minutes. Use another page or `pw --ext`.
- A login that a listed site shares with another site through a parent domain is not used unless the person says yes in the same popup. Even then dg does not give you its value: cookie, state and network reads leave it out. A script on an allowed or approved page can read a cookie without HttpOnly, and a page address (a reply, `tab-list`, `network`, a snapshot link) can hold a token. Do not read, repeat or save such a value.
- While a listed site is allowed, its sister sites (other hosts below the same parent domain) stay closed in this browser. Only `goto` or `tab-new` asks the person about one. A Yes restarts the browser. After a No, do not try that host again until the access ends.
- "The person ended the access while this command ran" means that the reply is dropped and the files that the command wrote are deleted.
- A command that fails with "the browser changed while the question was open" did nothing. Run it again.
