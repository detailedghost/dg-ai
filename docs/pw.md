# Pw browser skill

`dg pw` drives a browser through `playwright-core`: open a page, click,
fill, snapshot, screenshot, mock requests, record video, and save logins as
named states. `dg pw-code` runs arbitrary Node code against the page. The
skill is `plugins/dg/skills/pw/SKILL.md`.

`dg pw batch-open` and `dg pw --ext launch` open a batch of PR or
URL tabs with no pw session. See [Browser tabs and extension](browser.md).

## Browser

`pw open` picks `DG_BROWSER` (a browser binary path; `DG_VERIFY_BROWSER` is
an alias) when set, then a system Chrome, then Edge, then
another Chromium-family browser on PATH or in the usual app folders (Brave,
Chromium, Vivaldi), then a Chromium that `dg pw install-browser`
downloaded. `--browser=chromium` uses the same list without the Chrome and Edge
channels. `--browser=chrome` or `msedge` falls back to the full list when that
browser is missing, and prints `chrome not found, using <path>`. With none, it exits 3 and prints every location it tried.
`--browser=firefox` and `webkit` need the Playwright build
(`bunx playwright-core install firefox`). A system Firefox does not work. The skill tells
agents to ask first, because the download is about 150 MB.
`dg pw install-browser --remove` deletes it. See
[install](install.md#browser-download-for-pw).

## Blood Browser

Blood Browser (https://bloodbrowser.context.dev/) is a small headless browser. `pw open` runs it first for a headless `--scratch` open when the program is installed, and `dg doctor pw` shows if it is found. dg never downloads it: the person installs it.

The run that uses it first: local mode, headless after the WSL plan (on WSL, each `--scratch` open is), `--scratch` set, none of `--browser`, `--from`, `--profile` and `--wsl-headed`, no `DG_BROWSER` or `DG_VERIFY_BROWSER`, `pw.blood` on, `[pw] phi_sites` empty, and the program found. `--browser=blood` is the explicit choice, for one open, on a human request.

Runs that never use it: an open with no `--scratch`, `--profile`, `--from`, the Windows browser, `pw attach`, and each internal caller: `dg demo` (player and recorder), `dg demo --verify`, `dg verify`, the layout capture of `dg proto`, `ssms` and the CDP harness. They find their browser with `pickLaunch`, `chromiumExecutable` or `findInstalledChromium`, and none returns Blood Browser.

Three ways to turn it off: `dg config set pw.blood false`, `DG_PW_BLOOD=0` (beats the key), and `--browser=chromium` for one open.

When a session that dg picked fails in one of these ways, dg opens the same address one time in Chromium, while the session is clean:

| Failure | Reason in the notice |
|---|---|
| Blood Browser does not start or fails its start check | `Blood Browser did not start (<detail>)` |
| `pw state-load` (it never runs in Blood Browser) | `state-load does not run in Blood Browser` |
| A `goto` fails with a `net::ERR_` error | `the page did not load: net::ERR_<CODE>` |
| A `goto` times out | `the page did not load: timeout` |
| `Page memory limit exceeded`, or a timeout of a page script, `screenshot` or `pdf` that names no element | `the page script failed` |
| `Target crashed` or `Page crashed` | `the page crashed` |
| A `goto` whose main document has status 403 | `the site answered 403` |

dg reads only the start of the first line of each error, where the browser engine writes its own text, and the status. A 403 counts when it answers the `goto` and is still the last document of the page that the `goto` used. A 403 page that opened another tab does not switch, also when that tab closed again. A `snapshot` or `screenshot` of an element that times out starts nothing, because the element can be missing. Status 429 and each other status start nothing by themselves. A 429 answer is final for the session: after one main document of the session answered 429, in any tab and also through a redirect or a page that goes there by itself, dg never switches that session, whatever address, load or failure comes later. A verb that then fails for one of these reasons ends with the 429 line, and a new `pw open` starts fresh. When the 429 answer comes while Blood Browser closes for a switch, the session ends and Chromium does not start. When a `goto` fails before the main document answers (a network error, or a timeout with no answer), dg cannot know the status, and a switch loads that address again. dg sets no user agent, removes no automation mark, waits before no retry and never retries a 429 answer. The end of the Blood Browser process is not a reason: its daemon closes the session.

A session is clean while it ran only `goto` and the read verbs of `CLEAN_VERBS` (`pkg/skills-cli/src/pw/core/blood-fallback.ts`): `goto`, `snapshot`, `screenshot`, `pdf`, `console`, `network`, `tab-list`, `cookie-list`, `cookie-get`, `localstorage-list`, `localstorage-get`, `sessionstorage-list`, `sessionstorage-get`. A verb outside the list is never run a second time by dg, and a new verb is not clean until a person adds it with a reason. In a session that is not clean, dg stays in Blood Browser and the error ends with the dirty line. A session opened with `--browser=blood` never switches.

A switch carries the address only: no cookie, no storage, no tab and no history. The daemon of the session does the switch itself, inside its queue of verbs: it closes Blood Browser, opens Chromium, loads the last address that the caller gave, runs the failed verb one time, and answers the caller. The notice and the error of a failed load do not hold the address that dg loads again, because the address can hold a secret. The process, the session key, the socket and the record stay, so no other `pw open` can take the key and no command can reach another session. Chromium gets the same block and guard as each other open. Blood Browser runs only with an empty `[pw] phi_sites`, so a switch completes only with an empty list. dg reads the list before Chromium starts, before each step in Chromium, and again after the last browser work of the switch, before it replies. When a site is on the list, or the list cannot be read, at one of these times or in any other read since the verb started, dg closes the browser and ends the session. The caller gets one fixed reply with no address and no text of a page. It names the files that dg saved while the verb ran, and no file of another program, so that the caller deletes them, and the next step is a new `pw open`. A verb that names an element ref of Blood Browser (`snapshot e12`, `screenshot aria-ref=e12`) is not run in Chromium, because the ref can name another element there; the same holds for a selector with an escape that can hide a ref: dg loads the address, and the caller takes a new ref. When the address loads but its snapshot fails, the failed verb still runs. When a dialog is open in Chromium directly before the verb runs again, dg does not run it and names the next step. It does the same when the page that it loaded is not the current tab then. A command that arrives during a switch waits and then runs in Chromium; when it names an element ref, dg refuses it in the same way. dg also refuses a `pw-code` call that waited, because its code can hold such a ref. `pw close` during a switch closes both browsers and runs nothing again. When Blood Browser does not close in 10 seconds, or Chromium does not start in 20 seconds, the session ends and the error says so. A Chromium that starts later is closed, and one that is still starting ends with the daemon. When a browser does not close then, the session record stays. A read verb that fails in another tab than the one of the last `goto` starts no switch. A session switches at most one time.

A switch loads the address again with GET, so an address whose GET changes data on the server gets two requests.

Blood Browser does not start while `[pw] phi_sites` is not empty or cannot be read, and no approval changes that. `pw open` and the session daemon read the list before they look for the program, so with a listed site or a list that cannot be read they do not run the `blood-browser` program at all, not even for `--version`. `pw open --browser=blood` then exits 1, also when the program is missing, and closes no session that holds the same key. With an empty list, a missing program exits 3. `dg doctor pw` still runs `blood-browser --version` with each list, and opens no page. A Blood session that runs when a site joins the list refuses each verb but `close`, and dg keeps no download of that site, as in each other browser that it cannot block. Blood Browser has no profile and no saved login; a typed password cannot be stopped, so agents do not sign in when the open line says `- Browser: blood`.

dg tested the certificate checks of Blood Browser 0.1.1 (linux-x64) on loopback only, on 2026-12-26: a good certificate loaded, and a wrong host name, an expired certificate, a self-signed certificate and an unknown authority were refused, for a page, a fetch and a frame.

Not tested: intermediate certificate chains, revoked certificates, a certificate for a DNS name, a real site, and each other version or build of Blood Browser.

Blood Browser 0.1.1 reads its trusted authorities from /etc/ssl/certs/ca-certificates.crt only and ignores SSL_CERT_FILE. On a system without that file (another Linux, macOS), it has no trusted authority, so an HTTPS load fails there with a certificate error, and dg then loads the page one time in Chromium while the session is clean. Turn Blood Browser off on such a system. An HTTPS load on such a system was not tested.

pw attach is not changed: dg treats a Blood Browser server that a person starts as each other attached browser. dg refuses the attach while [pw] phi_sites is not empty. With an empty list, pw state-load works in that browser, because dg did not start it.

`DG_BROWSER` or `DG_VERIFY_BROWSER` that points at Blood Browser is refused by each command that reads it for a launch, with exit code 1. dg knows the program by the file name `blood-browser`, in capital or small letters, after a bare name is looked up on PATH. It checks the path, each symbolic link on the way and the file at the end, and starts no program for this check. The search for an installed Chromium skips a link on PATH that resolves to `blood-browser` in the same way. The program that `DG_BLOOD_BROWSER` names is refused in the same way under each name. The check misses a copy or a hard link with another name, and a wrapper script, when `DG_BLOOD_BROWSER` does not name that file. `pw list` and `pw close` do not read the variable for a launch and run as before.

Texts, limits and the next step for each notice: [the pw skill reference](../plugins/dg/skills/pw/references/blood-browser.md) and the [runbook](runbooks/pw-blood-browser.md).

## WSL

On WSL, `pw open` uses Windows Chrome or Edge over CDP when one exists, and
headless Chromium inside WSL otherwise. `--windows` forces the Windows browser.
`pw open` refuses to start the Windows browser, with `--windows` and as the
default, while `[pw] phi_sites` lists a site or cannot be read, because that
browser has no fresh page cache; the text names the reason and says to use
`pw open --browser=chrome` (add `--wsl-headed` to see it) or `pw --ext`. The
Proton inbox uses this browser on WSL, so it does not open on WSL while
`[pw] phi_sites` holds a site. `dg demo` does not record in it either then: it uses
headless Chromium inside WSL and says so.
`--wsl-headed` opens a headed browser through WSLg and is experimental. Agents
never pass it unless the human asks.

## Browser mode: auto, ext and local

`dg pw` picks one of two engines for each call. `local` drives a Playwright
browser that dg starts. `ext` drives your real browser through the paired
dg-ai-extension. The default is `auto`.

Order of choice, first match wins:

1. A local-only verb runs local. `--ext` with one is an error and exits 2. See
   the table below.
2. `--local` runs local. `--ext` runs ext. A call with `--headless` runs local
   in every mode, and `--ext` with it exits 2: your real browser has no
   headless window.
3. `DG_PW_MODE=ext` or `DG_PW_MODE=local`. `DG_PW_MODE=auto` forces nothing and falls through.
4. `pw.mode` in `config.toml`: `ext`, `local` or `auto` (default).
5. `auto`: ext when a paired extension is connected to a running daemon and
   the call fits the extension, else local.

`DG_PW_MODE=auto` and `pw.mode = "auto"` force nothing. Any other
`DG_PW_MODE` value makes `dg pw` stop with `DG_PW_MODE must be ext, local or
auto`.

`DG_BROWSER` is the path of the browser executable, for `pw`, `demo` and
`verify`. `DG_VERIFY_BROWSER` is an alias; `DG_BROWSER` wins when both are
set to different paths. If `DG_BROWSER` holds `auto`, `ext` or `local` in any
case, dg stops with `dg: DG_BROWSER is the browser executable path, not a pw
mode. Next: set DG_PW_MODE=<word>.` The old `browser.mode` key in
`config.toml` is an error that names `pw.mode`.

Set the mode for every shell with `dg config set pw.mode local`, or for
one command with `DG_PW_MODE=local dg pw ...`. See [config](config.md).

`--ext` with a local-only verb exits 2 with `pw <verb> runs only in local
mode`. CI, recorded fixtures and the extension's own tests use `--local`.

### What auto sends to the extension

Auto sends a call to the extension only when all of these hold:

- The extension is paired and reports connected. Otherwise the call runs local,
  with no error.
- The verb has an ext verb. The pw name maps to the ext name: `goto` to `open`,
  `tab-list` to `tabs`, `tab-new` to `new`, `tab-close` to `close`. Every other
  ext verb keeps its name. With `--ext` you type the ext name: `dg pw --ext tabs`,
  never `tab-list`.
- The call has no options and no session. `-s=<name>`, `--headless`,
  `--browser`, `--depth` and any other option keep the call local. The one
  option auto accepts is `type --submit`.
- The positional count fits the ext verb.

`pw select`, `close`, `tab-select` and `upload` stay local in auto mode, and
so does `tab-close` with an index. Their pw meaning differs from the ext verb
of the same name: `pw select` picks an option, `pw close` ends a browser
session, `tab-select` and `tab-close <n>` take a tab index, and `pw upload`
takes a path on this machine. Use the ext verbs with `--ext`, for example
`dg pw --ext select <tabId>`.

### Local-only verbs

These verbs never go to the extension, in auto mode or with `--ext`.

| Verb | Why it stays local |
|---|---|
| `route`, `unroute`, `route-list` | Request mocking uses Playwright interception. The extension cannot intercept or fulfill requests of your real profile |
| `network-state-set` | Offline and throttle emulation set a Playwright context state, not a real-browser state |
| `state-save`, `state-load` | They write or read a full cookie jar and storage in a plain file. That would copy the sign-ins of your real profile |
| `delete-data` | It wipes cookies and storage of a profile. The extension never does that in your real profile |
| `cookie-set`, `cookie-delete`, `cookie-clear` | Cookie writes in your real profile are refused. Local cookies belong to a throwaway Playwright profile |
| `video-start`, `video-stop`, `video-chapter` | Recording uses the Playwright context recorder |
| `tracing-start`, `tracing-stop` | Tracing uses the Playwright tracer |
| `pdf` | It uses `page.pdf()` of Playwright |
| `install-browser` | It downloads Playwright's Chromium. Your real browser needs no install |
| `kill-all` | It stops local pw daemons and sessions |
| `attach` | It connects to a browser over CDP, which is a local engine |

Firefox, WebKit, headless runs and CI also need local mode. Multi-viewport
capture for `verify`, demo video recording and the proto fingerprint use
Playwright, so they stay local too.

## Real browser (`--ext`)

`dg pw --ext <verb>` acts on the agent's selected tab in your real
Chromium browser through the paired dg-ai-extension. It needs a running
dg daemon session with the extension paired. The extension must be at least the
version in `PW_EXT_MIN_EXTENSION_VERSION` (`pkg/common/src/pw-ext-format.ts`),
which is the first release that understands `phiSites` and reports Stop to the
daemon. An older extension is refused with the update text: `pw --ext requires dg-ai-extension <version> or
newer; update the extension, reload it, and reconnect this session.`

Each paired agent gets its own Chrome tab group, titled with the agent name and
the folder name, for example `claude · psych-now-core`. The agent sees and acts
only on tabs in its own group. To give an agent one of your tabs, use the
extension popup.

The group ends with the session. When a session ends (`dg agent close`, a
disconnect, or a daemon switch), the extension closes the tabs the agent opened
and drops the sites kept for the group. The same holds for a second group
(titled with ` · 2`) and for a session with no group key. The extension closes
only the tabs the agent opened. Any other tab in the group stays open and leaves
the group: a tab you handed over from the popup, a tab you dragged in, or a new
tab you made in the group.

A group also closes by itself after 60 minutes with no agent activity and no
activity from you in it. Any `pw --ext` verb counts as agent activity. You are
active when you switch to a tab of the group or a tab of the group loads a page.
A session that is running a verb is skipped. The session stays paired, and its
next `pw --ext open` makes a new group.

The agent can also run `pw --ext close --group` when it is done. It closes the
tabs the agent opened and gives back every other tab in the group.

Groups kept by older versions of the extension still drain. Three ways remove a
kept group:

- A daily prune in the extension (Chrome and Edge) closes a kept group that no session took back
  for 7 days, with its tabs and its kept site list.
- The extension popup lists each kept group under "Kept tab groups", with its
  tab count and age, and a Close group button.
- `pw --ext groups` lists the kept groups as JSON lines (`groupKey`, `title`,
  `tabs`, `parkedAt`). `pw --ext close --kept <groupKey>` closes one, and
  `pw --ext close --kept --all` closes all of them. These verbs never touch a
  group a live session holds, and never touch your own tabs.

| Verb | Kind | Effect |
|---|---|---|
| `current` | read | URL and title of the agent's selected tab |
| `tabs` | read | The tabs in the agent's group, the selected one marked |
| `snapshot` | read | Accessibility tree with refs, and the visible text, on stdout. `--depth N` keeps the first N levels of the tree (0 keeps all) |
| `screenshot` | read | Visible part of the tab, saved to `dg stash pw`; brings the tab to the front first |
| `selection` | read | Selected text |
| `console` | read | Errors, and console warnings and errors after the first call |
| `tools` | read | Web MCP bridge: WebMCP tools the page exposes: name, description, input schema |
| `count <ref or selector>` | read | How many elements match, with tag, type, id and name for each. An id or name that looks like a generated id shows as `[redacted]`. Test a selector with it before `click`, `fill` or `upload`. A target can also be `getByRole`, `getByText`, `getByLabel`, `getByPlaceholder`, `getByAltText`, `getByTitle` or `getByTestId` with a quoted string and optional `.first()`, `.last()` or `.nth(n)` |
| `storage [local\|session] [--keys] [--key <k>] [--values]` | read | Keys of the page's localStorage or sessionStorage with type, length and JSON key structure. `--values` shows values after the site Allow; tokens and secrets stay masked |
| `fetch <path\|url> [--method M] [--json <body>\|--body-stdin] [--header Name:Value]... [--auth page] [--values]` | write | Sends one request from the agent tab to its own origin with the page's cookies. Output has the response shape like `network`. `--auth page` adds the page's own sign-in headers, which the agent never sees |
| `credential save <name> --from cookie:<n>\|header:<n>\|local:<k>\|session:<k> [--path a.b]` | write | Copies one sign-in value of the site into the dg credential store as `pw/<site>/<name>`. The value is never shown. Use it with `dg credentials exec` |
| `network [--filter <text>] [--limit N] [--since <ms>\|clear] [--values]` | read | The page's `fetch` and `XMLHttpRequest` calls, shape only: method, address with query values removed, status, header names, and the key structure and value types of JSON bodies. `--values` shows values after one Allow per site and session |
| `open <url>` | write | Opens an http or https URL in the selected tab, or in a new tab when the agent has none |
| `new [url]` | write | Opens a new tab in the agent's group and selects it; with no URL it opens a blank tab |
| `select <tabId>` | write | Makes a tab of the group the selected tab |
| `close [tabId]` | write | Closes a tab of the group; the selected tab by default |
| `close --group` | write | Closes every tab of the group and keeps nothing for the next session |
| `groups` | write | Lists the groups that older versions of the extension kept after a session ended, as JSON lines: `groupKey`, `title`, `tabs`, `parkedAt` |
| `close --kept <groupKey>` or `close --kept --all` | write | Closes one kept group, or all of them, with their tabs and kept site lists. A group a live session holds stays. Needs no site approval |
| `click <ref or selector>` | write | Clicks one element with the sequence a mouse sends: pointer and mouse over, enter and move, pointer and mouse down, focus unless the page cancels mousedown, up, then click, at the element's center. The events are synthetic, so a page that requires a trusted event does not react |
| `fill <ref or selector> <text>` | write | Types into one text field key by key, so pages built on React and similar frameworks see each change. It replaces the old value and stops at `maxlength`. It sets a number, email or URL field in one step, or a date or time field (`date` as `YYYY-MM-DD`, `time` as `HH:MM`, plus `datetime-local`, `month` and `week`), or picks one `<select>` option by value, then label, then case-insensitive label. A multi-select is refused |
| `press <key>` | write | Presses a key on the focused element, or on the page when nothing has focus: `Enter`, `Escape`, `Tab`, `ArrowDown`, `Backspace`, a plain character such as `a`, or a chord such as `Shift+Tab` or `Control+a`. Enter in a form field submits the form when the page does not handle the key |
| `fill <ref or selector> --value-env NAME` | write | Sets a password or secret field in one step from the CLI environment variable `NAME`. Needs `unmask` |
| `fill <ref or selector> --value-stdin` | write | Same, but reads the value from stdin. Needs `unmask` |
| `fill <ref or selector> --credential pw/<site>/<name>` | write | Fills a password from a stored credential. The agent sends only the name and never holds the value. The credential's site must equal the field's own site, and the field's page or iframe needs an unmask grant, which the browser asks for |
| `click`, `dblclick`, `hover <ref or selector>`, `mousewheel <dx> <dy> [--on <ref or selector>]`, `type <text>`, `press <key>` with `--trusted` | write | Sends real mouse and keyboard input (`isTrusted` is true) through the browser's debugger, for a page that ignores synthetic events. The browser asks you once per site and session for real mouse input (click, dblclick, hover, wheel) and once for real keyboard input (type, press); Chrome shows a debugging bar for the moment each action takes. `fill`, `check`, `uncheck` and `drag` do not take it |
| `click`, `dblclick`, `hover` with `--trusted --at <x>,<y>`; `mousewheel <dx> <dy> --trusted --at <x>,<y>` | write | Aims real input at a point instead of an element, in CSS pixels of the top viewport, for a control the page draws with no addressable element. `--at` needs `--trusted` and takes no ref or selector. The reply names what is at the point (tag, id, role and label only). A point outside the viewport, or over an iframe, frame, object or embed, is refused, and so is the untargeted wheel when its point is over one. The point is tested again before every command. `screenshot` prints the scale between its image pixels and these CSS pixels |
| `trusted --off` | write | Ends the trusted-input approvals of the tab group |
| `pick <ref or selector> <option text> [--trusted]` | write | Chooses an option of an ARIA combobox (types the text, opens the list, clicks the option; exact name first, then case-insensitive) or of a native `<select>` |
| `unmask [--minutes N]` | write | Asks you for a time-boxed unmask of the selected tab's origin. `N` is 1 to 60, default 15. `unmask --off` ends it |
| `upload <ref or selector> <file>` | write | Sets one file on a file input. On a drop zone or a text field it drops or pastes the file instead |
| `call <tool> <json-args>` | write | Web MCP bridge: runs one WebMCP tool of the page under Web MCP approvals |
| `dialog` | write | Shows the page's last `alert`, `confirm` or `prompt`, how it was answered, and the answer set for the next one |
| `dialog accept [--text <answer>]` | write | Accepts the next dialog on the page. `--text` is the answer a `prompt` gets |
| `dialog dismiss` | write | Dismisses the next dialog on the page. Each new page starts at dismiss |
| `go-back`, `go-forward`, `reload` | write | Moves the selected tab one history entry back or forward, or reloads it |
| `hover <ref or selector>`, `dblclick <ref or selector>` | write | Moves the pointer over one element, or double-clicks it |
| `drag <from> <to>` | write | Drags one element onto another |
| `mousemove <x> <y>`, `mousewheel <dx> <dy>` | write | Moves the pointer to viewport coordinates, or scrolls the wheel at the pointer |
| `mousedown [button]`, `mouseup [button]` | write | Presses or releases `left`, `middle` or `right` at the pointer |
| `check <ref or selector>`, `uncheck <ref or selector>` | write | Sets one checkbox or radio button to the wanted state |
| `type <text> [--submit]` | write | Types text key by key into the focused element. `--submit` presses Enter after it |
| `keydown <key>`, `keyup <key>` | write | Sends one key down or up event, for chords and held keys |
| `tab-select <tabId>` | write | Makes a tab of the group the selected tab, like `select` |
| `resize <width> <height>` | write | Resizes the window of the agent's tab. Each side is 200 to 10000. Refuses when that window also holds your own tabs |
| `eval <expression>` | write | Runs one JavaScript expression in the page and prints its value. `--raw` prints only that value, with the `### Result` heading left off. It refuses a site you have not allowed, with no popup |
| `localstorage-set <key> <value>`, `localstorage-delete <key>`, `localstorage-clear` | write | Writes the page's localStorage. It refuses a site you have not allowed, with no popup |
| `sessionstorage-set <key> <value>`, `sessionstorage-delete <key>`, `sessionstorage-clear` | write | The same for sessionStorage |

Rules:

- `snapshot` also reaches open shadow roots (refs work across them; closed ones
  are out of scope) and lists every visible iframe, even one that the page nests
  where the tree walk does not go. An iframe with no `src`, or one the page wrote
  with script, is listed and paired like any other, and uses its parent's origin.
- `snapshot` also lists the content of iframes, including cross-origin ones,
  under their `- iframe` line. A ref inside the Nth iframe is `f<N>e<M>`, the
  same form as plain `dg pw`. N counts frames from 1 in frame-tree order, parents before children.
  `click`, `count`, `fill`, `upload`, `hover`, `dblclick`, `check` and
  `uncheck` take these refs. `drag` does not. A ref comes from the last
  snapshot of that tab. After a reload, or if the iframe is gone, take a new
  snapshot. A CSS selector reaches the top document only. Frames that share an
  address and a size, and so cannot be told apart, show
  `[ambiguous frame: read only]`. Write verbs refuse refs inside them and `count`
  still works.
- Passing `--ext` gives the CLI the agent's tab group. The first verb on a new
  site in a session, `open` and `new` too, opens a small extension popup that
  asks you to allow that site for the session. Reads and writes both need it.
  A site is a scheme with a registrable domain from the Public Suffix List,
  plus any port that is not the default. One Allow covers `login.live.com`,
  `outlook.live.com` and `live.com`, and redirects between them do not ask
  again. `example.com:8080` is a separate site from `example.com`. The private
  suffixes count too: `a.github.io` and `b.github.io` are two sites. `http` and
  `https` are two sites. An IP address, `localhost`, a host with one label or a
  host with a trailing dot is its own site, port included. The popup names the
  domain and the host that asked. Verbs that ask for the same site at the same
  time share one popup.
  Deny, no answer in 60 seconds, or a closed window allows nothing, and no page
  is touched. After a Deny, verbs that were sent before the answer fail without
  a new popup; a later verb can ask again. Allowed sites live in
  `storage.session`. When the session ends, its list is kept in
  `storage.local` for the same folder and agent name, so it also survives a
  browser restart, and the next session with that pair starts with it. Sites
  you flagged as PHI are left out of the kept list, so the next session asks
  about them again. A Stop clears the kept list at once. See
  [Scope and Remember](#scope-and-remember) for grants that last longer. `tabs`, `select` and
  `close` ask nothing. `tools` and `call` are the Web MCP bridge: this site
  question does not gate them, and `call` uses [Web MCP approvals](webmcp.md)
  instead. Mailbox origins keep their guard.
- The agent's tab group opens in your last focused normal browser window. A new
  agent tab opens in the background, so your current tab keeps focus. A new
  window opens only when no normal window is open. The agent still never takes
  over the tabs you work in, because it acts only on tabs in its own group.
- The site popup shows four option cards: Allow, Allow read-only, Allow (PHI) and Deny. Pick
  Allow (PHI) for a site that shows protected health information. For as long
  as the grant lives, every verb that reads page data refuses that site, and
  the refusal says so. These are `snapshot`, `screenshot`, `selection`,
  `console`, `count`, `network`, `storage`, `fetch`, `call`, `tools` and `eval`.
  A `screenshot` is also refused when a frame of the page is on a PHI site,
  because the picture would show that frame. Other verbs still follow the
  Allow, but their replies hide page text on a PHI site: `tabs` and `current`
  show the tab number and the origin, with `(hidden: PHI site)` in place of the
  title, and a reply that names an element, such as `click` or `fill`, gives
  its role only. `press`, `keydown`, `keyup` and `type` name no role,
  `press Enter` and `type --submit` do not say if a form was sent, `press Tab`
  does not say where the focus moved, and `mousemove`, `mousedown`, `mouseup`
  and `mousewheel` name no tag, because all of these depend on page content. The
  focus still moves, and `type` says if a text field has it. Repeated `press Tab`
  and `type` can tell which radio button holds the answer. This is a known limit.
  A dialog read is refused as page data. A browser error on such a page reads
  "details hidden: PHI site".
  On such a page a verb may not search by text, label, name or value, because a
  yes or no answer would read the page one letter at a time. `click`, `fill`,
  `upload`, `hover`, `dblclick`, `drag`, `check` and `uncheck` take only a ref,
  `getByRole('role')` or `getByTestId('id')` with no options (in `--ext` for
  `click`, `fill` and `upload` only), or a CSS selector
  built from tags, `#id`, `.class`, `:first-child`, `:last-child`,
  `:nth-child(n)`, `:nth-of-type(n)` and `[id|name|type|role|data-testid=value]`
  with a space, `>`, `+`, `~` or a comma between parts. Every other form is
  refused with one text that does not say if the text is on the page. That
  covers `getByText`, `getByLabel`, `getByPlaceholder`, `getByAltText`,
  `getByTitle`, a role with a name, `:has-text()`, `:has()`, `:checked`, any
  attribute test but the five above, `>>`, `xpath=` and `text=`. `pick` is
  refused, and `fill` into a select refuses, because both look an option up by
  its text. A lost ref, no match and many matches share one reply, `check` and
  `uncheck` do not say if a box was already checked or did not change, in
  `--ext` and in local mode, and leave the focus on the box in both cases.
  `localstorage-delete`,
  `sessionstorage-delete` and the clears do not say if a key was there or how
  many. `credential save` refuses the `local` and `session` sources there. A
  ref comes from `snapshot`, which a PHI page refuses, so an agent uses ids,
  classes and tags. A page with no stable id, class or test id cannot be acted
  on by an agent. A selector can still tell if an element exists and is unique. The flag stays through an extension reload for as long as its
  session or tab group can come back, and the daemon adds the `phi_sites` list of its own
  config.toml to every request.
- A remembered or shared Allow (PHI) keeps the PHI flag. A new session that
  uses the grant has no prompt, and it still refuses page reads on that site.
  If any matching grant carries the PHI flag, the site is PHI for every session
  it covers, even a session that allowed the site without PHI.
  The mark does more than the grant: it makes `pw --ext` refuse page reads on that
  site, and hide its titles, addresses and element names, in every session and
  for every agent until the browser restarts. A plain Allow, an older grant or
  a grant for all sessions does not open it. The site question then shows no
  plain Allow card and points to the popup. "Everything" in the popup lifts it
  for that site. "Recording and prototypes only" keeps reads refused. While
  "Everything" is on, the site question names the address where agents can read.
- Allow read-only lets the agent read the site for this dg session and nothing
  else. It covers ten verbs: `open`, `new`, `current`, `snapshot`,
  `screenshot`, `selection`, `console`, `count`, `network` and `storage`. It
  allows no click, typing, upload, `eval`, `fetch`, Web MCP call or storage
  write. `network --values` and `storage --values` still ask their own values
  popup, and that Allow adds no site grant. The grant is for this session only:
  the scope and 30-day controls are off, and it is never remembered or shared.
  A Stop, a closed last tab, Revoke in the grants panel and Revoke all end it.
  `count` with a ref inside an iframe (`f1e1`) needs a full Allow on the site of
  that iframe; without one it fails and runs nothing.
- Under a read-only grant, each verb outside the ten names behaves as it does on
  a site with no grant. A verb that asks the site question, such as `click`,
  `fill`, `fetch`, `reload` or `dialog`, opens the site popup again, with no
  read-only card, and runs nothing before you answer. `eval` and the storage
  writes refuse at once, with no popup, until the site has a full Allow. `tabs`,
  `groups`, `select`, `tab-select`, `resize` and `close` ask nothing, because
  they only manage the agent's own tabs. `tools` and `call` keep their own rules
  (see above). A full Allow replaces the read-only grant. When one popup serves a read verb and a verb that needs full access,
  Allow read-only runs the read verb and refuses the other with
  `The person allowed read-only access; the agent may not use <site>. Nothing ran. Read-only verbs still run.`
- Read-only is not harmless. `open` and `new` load an address with your sign-in,
  and an address can change data on a site. `reload`, `go-back` and
  `go-forward` are not in the list, because they can send a form again; they
  need a full Allow. A site with the PHI flag stays closed to page reads under
  any grant, and a read-only grant never sets or clears that flag.
- Approve the sites before you go away. A prompt that waits for an answer holds
  the agent for 60 seconds, then the verb fails with `Nothing ran.`
- The grants panel lists a read-only grant as `Site access (read-only)` for
  this session. Revoke removes it with the values, unmask,
  iframe password and trusted input approvals of that site in this session, and
  the next read verb asks again.

### Scope and Remember

The site popup and the Web MCP popup have two selects at the foot. Scope is
"This session" or "All agent sessions". Remember is "Until this session ends"
or "30 days". The four pairs mean:

| Scope | Remember | Effect |
| --- | --- | --- |
| This session | Until this session ends | This session only. |
| This session | 30 days | This folder and agent group for 30 days. Off when the session has no group key. |
| All agent sessions | Until this session ends | Every agent, while this session lives. |
| All agent sessions | 30 days | Every agent for 30 days. |

Other approvals (values, unmask, password fill, trusted input) show neither
select.

Deny opens a box for a reason. Quick-pick chips fill it. The agent sees its
error text with the reason added in quotes. The extension removes control
characters, cuts the reason at 300 characters and escapes it. With no reason,
the text does not change. Every approval takes a reason.

To revoke a remembered or shared site grant, open Grants in the toolbar popup menu (the
"⋯" button) or in Options. Each row shows the site, its scope (this folder and agent group,
or all sessions), PHI yes or no, and the expiry date. A shared grant shows
"all sessions, until <session> ends". Revoke removes the grant and takes the
site off the allowed lists of the live sessions it covers and off the kept
site list of its group. It also ends the values, unmask, iframe password and trusted input
approvals of that site in those sessions. The next request for that site opens the prompt again.
Revoke all clears every remembered and shared grant. It also clears the plain site allows and the values, unmask, iframe password and trusted input approvals of every session, and the kept group lists, so running agents ask again. A Stop clears the grants of that session. A request that runs while you revoke its site or its Web MCP tool ends: nothing more runs, and the agent gets no result.
- `pw.phi_sites` in `config.toml` flags sites for good, so no one has to tick
  the checkbox each session. It holds site keys such as `https://ehr.example.org`:
  a scheme, a registrable domain and any non-default port. A listed site and its
  subdomains refuse the same verbs. Add a site with
  `dg config set pw.phi_sites '["https://ehr.example.org"]'`. Every write that
  dg makes to `config.toml` refuses a change that removes a site or narrows one
  to a smaller host, scheme or port, and says that the person edits
  `config.toml`. This guards against an agent that uses dg. It is not a boundary
  against a program that has your own file rights: such a program can edit the
  file, set `XDG_CONFIG_HOME` for a daemon it starts, in either mode, or run
  `dg config edit` with its own `EDITOR`. In `--ext` mode the CLI and the
  daemon read the list and send it with each request, because the extension
  cannot read `config.toml`. An address that an agent gives to `open`, `new`,
  `goto` or `tab-new` loses its `#:~:` text directive, so the browser does not
  scroll to a text. Tab, newline and carriage return are removed from the
  address first, as the URL parser removes them. A `blob:` or `filesystem:` page counts by its inner origin
  and `view-source:` by its target, in `--ext` mode also for a frame. An extension that does not
  know `phi_sites` rejects every `--ext` call while the list is not empty, so
  update the extension or pass `--local`.
- Local mode blocks a listed site in a browser that dg starts. This covers
  Chromium, Chrome and Edge. `open --windows` does not start while the list
  holds a site. The same block covers the browsers of `dg demo` (including `--verify` and the recorder),
  `dg verify` and `ssms`. The block holds a listed host and its subdomains on
  every scheme and port, so `https://ehr.example.org` in the list also blocks
  `http://ehr.example.org:8080`, and it holds the spellings with a trailing
  dot, in upper case, as an IDN or as an IPv4-mapped IPv6 address.
  The launch flag is the block. The browser starts with
  `--host-resolver-rules`, which stops page, frame, popup, redirect, fetch,
  worker, WebSocket and WebRTC requests that need a name lookup, also those
  that a redirect, a SharedWorker or a Worker starts. The route and the guard
  are help. A route in the context aborts each request to a listed host and
  closes each WebSocket to one, before the cache or a service worker can
  answer, but Playwright does not send a redirect, a SharedWorker request or a
  Worker WebSocket to it. A guard blanks or closes any tab or frame that shows
  a listed page or a page of the browser itself (`chrome://history` and the
  like), after it has loaded. The route exists only while the list is not
  empty and goes when the list becomes empty, because Playwright turns the HTTP cache off while a route exists.
  A read of `config.toml` that fails while the browser runs (a typo, a missing
  bracket, a deleted file) keeps the last list for the guard. While it fails,
  `pw` refuses every verb but `close` and names the config error, even when the
  last good list is empty; a verb that is running returns the same error and no
  data, and a running trace and video are discarded. `pw close` still works when the
  CLI cannot read the file, so the person can close the browser first. Open tabs stay as they
  are, because dg cannot tell what the new list holds.
  The flag is read once at launch. A host that joins the list while the browser
  runs has no flag in it. Then `pw` refuses every verb but `close`, with a text
  that says to close the browser and open it again; the guard still cuts open
  listed tabs, cancels a download from a listed address or that a listed page or frame started,
  also when the file comes from another host, and deletes one that it
  saved (it tries again when that fails, and a notice names the path), and discards a trace or a video that runs. A request that a page
  already in the browser sends to the new host is not stopped, so close and
  open again soon. Removing a site from the list also needs a new browser
  before the flag lets it through.
  A proxy can skip the flag, because the proxy looks up the name. A proxy from
  the environment (`http_proxy`, `https_proxy`, `all_proxy`, `ftp_proxy`,
  `socks_server`, in any letter case) is
  told to skip every listed host and its subdomains through `no_proxy`, also
  with a trailing dot, and an IPv4 address also in its IPv4-mapped IPv6 form. A PAC file that
  `auto_proxy` names is not skipped by `no_proxy`, so the probe below fails the
  start; the headless shell ignored `auto_proxy` in the test, so this is not
  proven.
  After each start, dg asks the browser to load a name that does not exist
  below each listed host and the exact host (also with a trailing dot, and the
  mapped IPv6 form of an IPv4 entry), over http and https, and starts only when
  each answer is a name error. The exact host and an IP host are loaded on port
  5, which no web server uses, so a proxy that takes the request asks for a
  closed port and never for a page; while the block works nothing is sent. The
  flag also maps one invented name to a closed local port; if that name does not
  get a refused connection, nothing proves that the browser applied the flag and
  the start fails.
  `ssms` and the extension check of `dg demo --verify --ext` run the same
  probe over raw CDP. `ssms` refuses to start when `messages.google.com` is
  listed. A site with preloaded HSTS counts: the answer is read from the
  first address of the redirect, and only the upgrade to https that the browser makes itself counts; a redirect that a
  proxy answers fails the start. A proxy that the browser takes from the system, a PAC file, or the
  Windows proxy cannot be skipped, so the start fails
  with a text that says so. A PAC file that matches on the port or the path of
  the exact host is not found. An empty list changes nothing: no flag, no `no_proxy`, no probe.
  `goto` and `tab-new` refuse a listed address before the browser runs, name
  the site and promise no allowance. A blocked request from a page adds a notice to the next reply. A bare
  IP address or a second DNS name of a listed host is another name and loads;
  no cookie of the site goes with it.
  A pw daemon that ran before this guard existed has no guard version in its
  session record. `pw` refuses every verb but `close` for it while the list is
  not empty or cannot be read. A tab or frame that must stay closed and does not
  close stops every verb but `close`.
  `attach`, Firefox and WebKit cannot be guarded: dg cannot set the flag, and
  the guard would close the person's own tabs. They refuse to start while the
  list is not empty, and a running one refuses every verb once the list grows.
  `run-code` is refused while the list is not empty, because its page holds the
  cookies of a listed site and `page.request` sends requests from dg itself.
  `cookie-list`, `cookie-get` and `state-save` leave out a cookie that a listed
  host sends or sets, which includes a parent domain cookie, and the stored
  origins of a listed host. `state-load` and `open --scratch --from` skip them. A parent domain cookie
  (`Domain=.clinic.example` of a listed `ehr.clinic.example`) is a login that
  the listed site shares with its siblings. dg does not reuse it by default: it
  clears it from the browser at start, before each verb and every second, also
  when a profile stored it, a saved state seeded it or a page set it later, so
  an unlisted sibling gets no such cookie and `document.cookie` shows none. The
  next reply without `--raw` says that a shared login was withheld, and that a sign-in that
  uses the parent domain does not stay in this browser while the site is
  listed; it names no cookie, and it shows once for each parent domain in a
  session. The clear deletes the cookie from the profile, and it removes the
  login of an unlisted sibling that uses the same parent domain. A host-only
  cookie of an unlisted parent host is not shared (a browser never sends it to
  the listed host), so it stays, and the cookie verbs and a saved state keep it. When a clear removes a cookie, it also
  clears the recorded requests of each tab and discards a running trace, so
  `network --request-headers` and a trace zip cannot show it afterwards. A
  clear that fails or takes more than three seconds fails the start; a later
  verb refuses to run, like a config error, until a clear works. A cookie that
  a verb sets can go with a request of that verb, and one verb can read a
  script-readable cookie (`eval` that fetches the sign-in address, then reads
  `document.cookie`) before the next clear; an HttpOnly cookie is not open to
  that. The person decides whether a shared login stays (see the allow rules
  below). An agent `route` never gets
  a request to a listed host. The checks of a listed page that remain in
  `dispatch` (the refusal of read verbs, the target rule, the hidden titles and
  the held back console lines) stay as a second layer. They also hold when a tab
  that the verb used, or a frame in it, was on a listed page or on the new tab page for a moment
  while the verb ran, and a title is left out when the address changed while the
  title was read. A blank popup counts by the page that opened it, also when that
  page moved to another site or closed later. `check` and `uncheck` dismiss a dialog
  that they open on a listed page. The reply does not report it, nor a download, a
  new tab or a new page, because each can tell what the box was. The next command
  shows where the browser is. Both verbs refuse to run while a dialog is open on
  the page. `cookie-list` is refused while any open tab is on a listed
  page. In local mode a person
  cannot sign in to a listed site until the person allows it in the extension
  popup (below), or use `--ext`. The new tab page that the
  person opened is not closed. While the list is not empty, `goto` and
  `tab-new` refuse it, and `pw` gives no snapshot, title, address, text lookup
  or page read of it. A verb that began before a host joined the list, and
  that the browser has no block for, returns the stale-list error and no data;
  pw deletes each file that the verb wrote and puts back the old content of a
  file that it replaced. The error names a file that pw could not undo, so
  delete that one. A persistent browser that starts while the list is not empty (pw
  with a profile, the demo recorder, `ssms`) gets a new empty HTTP cache
  directory, deleted when the browser closes, so a response that the profile
  cached before the site was listed cannot answer. dg does not wipe a profile
  that you name, but while the list is not empty each start deletes the stored service workers of
  every site from it, because a worker answers with no request and a restored tab
  can run one before dg reaches the browser. A site registers its worker again at the next
  visit, and a push subscription of that worker is lost. A worker store that dg cannot delete, or that is a link to a place outside the profile, fails the start. The recorder and `ssms` still delete the service worker stores
  of their own profile, because they have no guard. Proven only with the
  Playwright headless shell on Linux: Chrome, Edge, macOS and headed browsers
  are open. A cache directory that a killed daemon left behind
  (`dg-phi-cache-<pid>-...` in the temp directory) is removed at the next
  start by a dg process of the same user, when the pid in its name is gone and the directory holds the marker of dg. A process in a container with its own pid
  space can see a live pid as gone and delete that cache, so the browser loses
  its cache; nothing leaks. Data that a page of an unlisted origin stored itself (Cache Storage,
  local storage) is that origin's data and is not covered. A trace or a video
  is stopped and deleted when a new tab page opens or when the guard cuts a tab or
  frame, and `video-start` is
  refused while one is open. `tracing-start` is refused while the list is not
  empty, so a trace cannot start in a browser that holds a listed site; a trace
  that started before a site joined is discarded as above, and `tracing-stop`
  then says so, as it does after a clear of a shared login. A trace or a video
  that does not stop is tried again each second, and no file is saved meanwhile. Any
  change of the list, or a read of it that fails, discards both. `network` leaves out
  each request to a listed host or with a listed address inside its own address. It hides the
  value of each `cookie` header while the list is not empty, and the whole value of a header or a
  body that names a listed host. The address of an unlisted page that holds a listed one is cut to its origin, and a console line, a page title, a dialog text, a download name, a response status text or a browser error that names a listed host is hidden in full (also in the errors of `dg verify` and `dg demo`), because a text does not say where an address ends. A
  host name counts anywhere in an address or a text, also without a scheme. While a tab
  shows a listed frame, pw records no console line and no request of that tab, and the same holds for a page of the browser itself. The cut forgets what came during it. A
  verb that ran while the list changed in any way, or while the list could not be
  read for a moment, gives no reply; run it again. A verb that goes on after its reply
  because a dialog opened writes no file when the list changed. When the list changes during the
  check before a verb, the check runs again first. While the request block of the
  browser is not in place, every verb but `close` is refused. `state-save`,
  `state-load`, `cookie-list` and `cookie-get` show no Playwright code while the
  list is not empty, because that code has no filter. The recorder and
  `ssms` hold their profile, and so does each `pw` browser with a profile, so none of
  them deletes the stores of a live browser. A second one stops and says that the
  profile is in use. The recorder, `ssms` and a `pw` browser do not start on a profile
  whose folder is a link to a place outside it. Before a `pw` browser or the recorder starts on a
  profile, dg deletes the shared logins of listed sites from its cookie store, because a
  restored tab can send them before the guard runs. When the store cannot be read, or is a link to a place outside the profile, the
  start fails. None of them starts on a profile that another browser has open. A `pw` session keeps to the list of the `config.toml`
  that opened it; from another `DG_HOME` with a list, every verb but `close` is refused.
  `pw close` reads the list a last time and deletes a download, or a video that still
  runs, of a site that joined since the last check. When pw cannot delete such a
  file, each reply and `pw close` name it, so the person can delete it (a `--raw` reply only when the command fails). A download
  that is still being saved is canceled, and its file goes also when its site leaves the list before the
  save ends. Each read of the list that finds a change checks the downloads at once, also the read after a verb. A download is
  written to a private folder (`.pw-*`) beside its place first, and pw moves it when it is complete. A download that changed
  after it was saved can hold work of the person, so pw does not delete it: it takes away all access
  to the file (mode 000), keeps it in place and names its path, never its content, in each reply until it is gone.
  The mode stays after the browser ends. It stops a normal read of the file. It does not stop a program that runs as
  you and unlocks the file again. On Windows mode 000 has no effect, so pw keeps the file and names it as still readable;
  the person must look at it and delete it. `pw kill-all` checks the downloads of each live session against the list
  before it kills the daemon, also while a verb runs, for up to three seconds a session. It waits up to two of them for the downloads that it canceled. It names each file that the check could
  not delete. A daemon that does not answer in that time is killed with its downloads as they are; while the list is not empty,
  `pw kill-all` and `pw close` then say so and name the output folder. They do the same for a daemon that is too old to check its downloads. Edge is reported to serve that page
  from `https://ntp.msn.com`, which pw treats the same way (unconfirmed, and not
  run against Edge).
  `dg demo` re-reads the list once a second during a recording and once more
  before it keeps the video, and stops the run and keeps no video when a host
  joins that the browser has no block for, also while the video is encoded.
  `dg demo --verify` also refuses a plan that opens a listed host or a page of
  the browser, and the player command ignores a `profile` in its job.
- A PHI site refuses capture by default. `dg proto --ext` and the tour recorder
  of the extension (`Alt+Shift+D` or Record demo in the popup) refuse a page on
  a PHI site: no tab opens, no stream starts, and no preview picture is taken.
  A recording that is running is dropped, with no frame kept, as soon as its
  tab moves to a PHI site, a site becomes PHI, or an allowance ends. The text
  tells the person why.
- The person can allow PHI use for one site, in the extension popup only. The
  popup shows "PHI is okay here" on a PHI page with three choices. Off is the
  default. "Recording and prototypes only" lets the capture paths above work;
  agents still cannot read the page, its titles or its values. "Everything"
  makes the site act like a site that is not PHI. The site stays marked as PHI
  in both cases. The popup and a small note in the page say which allowance is
  on. One line in the popup says when it ends: when the person turns it off,
  when any agent session ends (by `dg agent close`, by Disconnect in the
  popup, by Stop, or because its group lost its last tab), after Stop, Revoke or Revoke all, when the browser
  restarts, and when the extension reloads. It ends earlier than the person's
  choice on purpose: the end of any session clears every allowance, so the
  person gives it again.
  - The popup sends the site it showed with each choice. The extension refuses
    a choice when the tab shows another site now, and says why. When the tab
    changes site while the popup is open, the popup drops the choices and says
    "The tab changed. Open the popup again." Off applies to the site that was
    shown.
  - It covers one exact origin, not the subdomains. It lives in
    `storage.session` and never goes to disk. No CLI verb, daemon frame, config
    key, page script, content script message or Web MCP tool can give, widen
    or extend it, or open a prompt for it. The extension takes it only from its
    own popup page. An agent that needs it gets a refusal that says to ask the
    person to use the popup.
  - It also applies to a site from `pw.phi_sites`, for this browser only.
  - A site that the person flagged as PHI in the site question stays PHI for
    capture and for pw reads, titles, addresses and element names in every
    session and for every agent until the browser restarts.
    Ending a session, closing a group, Revoke and Revoke all do not clear it,
    and a 30-day grant of another group that was flagged counts too. A browser
    restart or an extension reload clears it. After that, `dg proto --ext` asks
    no site question, so it treats the site as PHI only through the list in
    `pw.phi_sites` or through a flag that the site question set again. A host
    with a final dot counts as the same site as the host without it.
  - Agents can see that a site is PHI and which allowance is on: the refusal
    text and the `### Page` block say so. This tells an agent that the person
    judged the site, and that the person was at the browser. It does not tell
    the agent what the page holds.
  - Each frame is checked by its own origin. An allowance for the page does not
    cover a PHI frame of another origin. The recorder and `dg proto --ext` check
    every frame of the tab, visible or not, when a take or a request starts,
    when a frame commits while it runs, around the preview picture and at save.
    The person allows a PHI frame in the popup on a tab of that frame's site.
    Frames that cannot be listed refuse the capture. A blank tab does too,
    because a PHI page can have filled it.
  - A reply that began under an allowance and ends after it ended, or after the
    tab moved to a PHI site, is dropped. The text names both causes.
  - The daemon sends the extension the list of `pw.phi_sites` when the
    extension connects and after a keepalive that sees the list change, so a
    change reaches the extension within 20 seconds. The extension keeps the last
    list in `storage.session`. Until it has a list, or when the daemon could
    not read `config.toml`, it refuses every capture and says why; it does not
    call the page a PHI site. The list comes with a dg session, so after a
    browser restart it needs the daemon and one connected dg session before it
    can record or prototype. The extension only adds to the
    list: a site that the person removes from `config.toml` stays PHI in the
    extension until the browser restarts or the extension reloads, and its
    refusal text still names `config.toml`, an empty or unreadable list removes
    no site, and frames are applied in the order they arrive.
  - The popup allowance above is for `--ext` and the extension. In local mode
    the person allows a listed site for one dg browser through the site question.
    `dg demo` in local mode refuses a plan whose start, steps or setup touch a
    site in `pw.phi_sites`, and drops a run that reaches one. The demo browser
    also blocks each listed host at launch, on every scheme and port, as
    described above, and no allowance opens one there. `dg proto --ext`
    has no check of its own: the extension decides, and an allowance from the
    popup reaches a site from the list.
- The person can allow one listed site in dg's own browser, from the same site
  popup that `pw --ext` uses. Only `goto` and `tab-new` can ask, and only for an
  address that a list entry covers; a redirect, a frame or a page script never
  asks. The pw daemon of that browser sends one `dg-site` request through the dg
  daemon, outside its verb queue. The extension shows the entry, the browser
  session name and the asking agent. The popup shows No (the default) and Allow.
  It has no PHI card, no scope, no 30 days and no reason box, because they do
  nothing for this browser. It says that every agent that uses this browser can
  read the pages of the site, that a sign-in stays in the browser profile, and
  that Allow opens the browser again and closes the tabs of every agent that
  uses it. It also says that sister sites stay closed in this browser until the
  access ends. Only a click in that popup window counts. The answer repeats the
  entry, the browser session and the one-time id that the pw daemon made, and
  the pw daemon compares all three with what it asked (a shared login question
  also repeats the site); any other answer is dropped. The browser must still
  be the same launch (the pw daemon counts launches) when the answer arrives.
  - The popup names the asking agent and the browser session. When several dg
    browsers ask about one entry at the same time, the person sees one popup.
    An Allow counts only for the browser session that the popup names. The
    others get a fixed refusal and can ask again at once, with no 10 minute
    hold, because nobody said No.
  - Allow relaunches Chromium on the same profile with the entry left out of
    `--host-resolver-rules`, the proxy skips and the probe. The flag, the guard,
    the route, the stale-list check and the page hides all follow the list
    without that entry. The pages of the browser itself follow the whole list:
    they stay closed, and the new tab page stays hidden, while an entry is
    allowed. Two entries that cover one address are asked one by one,
    and one No allows none. The cookie verbs, state files, `network`, traces and
    `run-code` still follow the whole list, so an allowance shows pages to
    agents, and no verb returns a login value from the cookie store. A script on
    the page can still read a cookie without HttpOnly (see the limits below). `tracing-start` stays refused while
    the list is not empty.
  - The allowance is in the memory of the pw daemon. It is not in the session
    record and it ends when the browser closes, or when its entry leaves
    `pw.phi_sites` (the pw daemon reads the list every second and before each
    verb, so a removal and a return inside one second can go unseen). A real-browser Allow, a PHI
    mark, a 30-day grant or an all-agents grant cannot admit this browser, and
    an answer here never writes any of them.
  - A No, a closed popup or a timeout holds the entry for 10 minutes: the
    extension keeps one time for each entry (`storage.local`), whatever the
    agent session or the browser session name. The question about a shared
    login has its own 10 minute hold. No agent can reset it. Stop does
    not clear it.
  - Stop ends the allowance. While one exists the pw daemon asks the dg daemon
    whether the asking agent session is still alive: before a verb, after a
    verb and before its reply, before it applies an Allow, and on a 5 second
    timer that runs outside the verb queue. The extension answers from a list of
    the sessions that hold access in dg's browser. Stop, Revoke all, Unpair and
    Turn off remove a session from that list. Any error, a timeout, a lost
    connection or a Stop closes the browser and opens it again with the full
    block at once, also while a verb runs or waits. A verb whose access ended
    while it ran gets an error and no page data. dg deletes the files that this
    verb wrote (snapshot, screenshot, PDF, `--filename` output, video, state
    file, download) and refuses a write that comes later. A file that existed
    before the verb is never deleted: dg puts its old content back. A video that
    still records is deleted before the browser opens again. The time from a Stop to the end is at most 5 seconds for the
    timer plus the round trip. A lost daemon or a lost extension ends it after
    at most 5 + 8 + 5 seconds: the timer, the alive timeout and the grace for
    the reply. A change of `config.toml` (nanosecond mtime, size or inode) ends
    every allowance and login approval, so an entry that leaves the list and
    returns between two polls does not keep its allowance; the check runs every
    second.
    A removal wins over an answer that is still on its way: for 20 seconds
    after Stop, Revoke all, Unpair or Turn off, the extension refuses the alive
    check, a new question and a late Allow of that session. After a crash of the pw daemon the allowance is gone and dg asks
    again. With no extension, an old extension or no agent session id, the entry
    stays blocked. A click is the only way in, with this limit: a program that
    starts the pw daemon with another `DG_HOME` can answer from a false daemon,
    like a program that edits `config.toml`.
  - The popup lists each session that holds access in dg's browser, also one
    with no tab group, with a Stop button. "Revoke all" and "Unpair" end that
    access too, and "Revoke all" turns "Always allow shared logins" off and
    answers each open question about dg's browser with No (with its 10 minute
    hold). The popup shows "Revoke all" also when this access is the only
    grant. A session leaves the list about 30 seconds after its browser closes.
  - While an entry is allowed, every other host below its shared parent domain
    (a sister site, and the parent domain itself) is closed in that browser, in
    a tab, a frame, a request and a WebSocket. A page there could otherwise read
    the parent-domain cookie before dg clears it. The block is the launch flag
    and the request abort of a listed site. An agent `route` cannot answer for a
    closed host, and each start with an allowed entry deletes the service
    workers of the profile, for every site. The browser tells the parent domain
    itself, by its cookie rule, so a whole public suffix is never closed, and an
    unrelated site stays open. `goto` or `tab-new` to a sister host asks the
    shared login question for that host. Yes opens that one host, not its
    subdomains, and opens the browser again, which closes the tabs, ends each
    other login Yes and loses the session cookies of the allowed site. A No, a
    timeout or no extension keeps the host closed until the access ends, with no
    second question. A sign-in flow or a page part (an API, a CDN, an image)
    that needs a sister host does not work without a Yes. A second listed site
    that the person allowed is open too. With a proxy from the environment, the
    allowed site and its sisters are reached without that proxy.
  - At most one dg question is open for one asking session, and at most three
    are open in total. The others get the busy refusal at once, with no
    10 minute hold.
  - A shared login (a cookie of a parent domain that a listed site shares with
    other sites) is not reused by default. dg moves it into the memory of the
    pw daemon before it clears it. A login that a kept profile stored before the
    start is deleted before the browser opens, so dg cannot offer it and the
    person signs in again. When a `goto` or `tab-new` reaches a host
    that the cookie domain covers, the same popup asks: "this site shares a
    login with the listed site; use it here?" The default is No. Yes puts the
    cookie back as a host-only cookie of that one host, and only when it is
    HttpOnly. The parent-domain cookie stays cleared, a sister site is asked on
    its own, and a cookie that script can read is never put back. The put-back
    cookie is a session cookie. It is removed when the approval ends (Stop,
    Revoke all, a list or file change, the asking session ending) and when the
    browser closes or opens again, because a Yes ends with the launch that it
    was given for: after an Allow opens the browser again, dg asks again. No
    verb shows its value: cookie, state and network reads leave it out. A script
    on an allowed or approved page can still read a login cookie without
    HttpOnly (see the limits below). No, a
    timeout or no extension keeps the cookie cleared and drops the copy. Each Yes
    belongs to one agent session, one entry and one host. When two agents share
    one browser and the person stops one of them, the cookie stays only while
    the other one has its own Yes for that host; both use one browser, so the
    pages that are open there stay open. An agent with no Yes of its own cannot
    open that host with `goto` or `tab-new`. A login
    that another listed entry also shares is not put back. A sign-in flow that
    needs the parent-domain cookie on another host does not work.
  - A sign-in on the allowed entry itself is kept without a second question,
    for the host of that entry only, in the same way (HttpOnly only, host-only,
    session-only, removed when the allowance ends). The popup says that it works
    on that site only.
  - Where the login value lives: dg writes it to no file of its own, no log, no
    reply and no trace. After a Yes the browser holds the host-only cookie as a
    session cookie. Full Chromium also writes session cookies to the cookie
    database of a kept profile, up to 30 seconds later, and dg found no
    Chromium setting that stops it; the headless shell does not write them.
    When the approval ends, the browser deletes the row, also up to 30 seconds
    later. A hard kill of the browser (`kill -9`, a power loss) leaves the row
    on disk until dg starts that browser again. At each start with a kept
    profile and a list that is not empty, dg deletes every session cookie before
    any page loads, so the login is not used again with no question; session
    cookies of other sites go too. Until that start, a program with the file
    rights of the person can read the row: dg starts Chromium through
    Playwright, which uses a fixed, public key on Linux and a mock keychain on
    macOS. The same holds for the sign-in cookies
    that a site sets for its own host.
  - `network` follows the whole list. While the list is not empty it shows
    the value of a request header only for a short list of names (`accept*`,
    `content-type`, `content-length`, `user-agent`, `sec-ch-ua*`, `sec-fetch-*`,
    `cache-control`, `pragma`, `upgrade-insecure-requests`). Each other header
    shows as hidden. It refuses `--request-body`, also for an allowed entry. It
    prints no response headers or bodies. An address in its output can still
    hold a value that the site put in the address, such as a token. The page
    address in a reply, `tab-list` and a link address in a snapshot can hold one
    too. `tracing-start` and `run-code` stay refused.
  - Limit: while no entry is allowed, an unlisted site can set a parent-domain
    cookie, and an open page of its sister site can read it for up to 1 second.
    The window starts again each time the site sets the cookie, so a site that
    sets it all the time keeps it readable almost all the time.
  - Limit: agents do not get a login value from dg, but a script on an allowed
    or approved page, `eval` included, can read a cookie without HttpOnly. For a
    parent-domain cookie this lasts for up to 1 second each time the site sets
    it, until dg clears it. dg never puts such a cookie back.
  - Limit: a page that echoes its own request headers or its cookie into its
    body shows the login value to any agent that reads that page. dg cannot see
    that. This holds for the site that was asked about too. It is the reason
    why Yes is a decision of the person and why the default is No.
  - "Always allow shared logins" can be turned on only in the Yes popup. The
    value is signed by the extension and tied to a live nonce, like the 30-day
    grants, so a script in a content script world cannot turn it on; an unsigned
    or damaged value reads as off. The options page shows it and turns it off,
    never on. Turning it off ends a login that is in use because of it: the
    session loses its access in dg's browser and the next question asks again.
- The e2e test `phi-dg-browser-chain.spec.ts` runs the real extension build, a
  temporary dg daemon and real clicks. It needs `PW_E2E=1`, Linux, the
  Playwright Chromium and an unprivileged network namespace (`unshare`), so it
  cannot reach the dg daemon that you use.
- `eval` and the storage write verbs (`localstorage-*`, `sessionstorage-*`)
  never open the popup. On a site that is not allowed yet, they refuse. Run a
  navigation or read verb first so the popup asks, then repeat the write.
- Each agent tab shows a small ghost in the bottom-right corner. It floats,
  blinks and looks around. Hover it, or focus it with the keyboard, and it
  jumps and wiggles with speed lines in the agent's group color. A bubble
  then says "<agent> is driving", shows what the agent is doing right now (for
  example "Clicking Sign in" or "Opening github.com"), and offers a Stop button.
  The daemon writes that step for each verb; it names a page host or a visible
  label and never a typed value. An extension older than 9.12.0 gets no step
  and shows no line. The ghost is small,
  so it does not cover a page's fixed header or search box, and it does not
  change the page layout. It sits in a closed shadow root in the extension's
  own script world, and it holds still under reduced-motion settings.
  Stop ends that session's control at once: verbs in flight fail, unmask
  grants and allowed sites go away, the tab group returns to you, and
  each later verb fails with an error that names Stop until a new dg session
  starts. Only a real click counts; a page script cannot press it. The
  toolbar popup also lists each session that drives agent tabs, with its tab
  count and a Stop button that runs the same Stop. Use it when a page's own
  modal dialog covers the ghost. The settings page lists the tabs of each
  agent on its Agents tab. Stop does not revoke Web MCP grants; the
  toolbar popup revokes those in Grants, under its "⋯" menu.
- Each dg session has its own tab group. The CLI picks the session from
  `--session <id>`, then the `DG_SESSION_ID` environment variable, then the one
  Closing the last tab of an agent's group also ends that session's control,
  with an error that says the last tab was closed. Closing any other tab ends
  nothing. The daemon is not told of a Stop for it.
  session registered for the working directory. Under `--ext`, `--session` takes
  a dg session id, not a pw browser session name.
- Every verb acts on the agent's selected tab. `--tab <id>` targets one tab of
  the group once and does not change the selection. `tabs`, `new` and `select`
  take no `--tab`. `close` takes a tab id or `--tab`, not both. `close --group`
  takes neither. `groups` and `close --kept` take no `--tab`.
- A tab outside the agent's group is refused. If you close the selected tab or
  drag it out of the group, the agent is told to run `pw --ext tabs` and then
  `pw --ext select <id>`. A group holds at most 200 tabs.
- `screenshot` brings the tab to the front, captures it, and leaves it in front.
  It also restores a minimized window.
- The page function checks the document URL against the tab URL before it
  acts. If the page changed, nothing runs. A reload at the same URL is not
  detected.
- Browser settings pages (`chrome://`, `edge://`, `brave://`, `about:`),
  extension pages, `file:` pages, the web stores, private windows, and the
  signed-in Proton Mail tab are refused. `tabs`, `new` and `close` still run
  when the selected tab is one of them, and `tabs` shows those tabs without their
  URL or title. `open` navigates a settings page to a web page. The Proton Mail
  tab is never read, closed or navigated.
- Outlook on the web is not a mailbox tab. pw --ext fully controls Outlook
  pages like any other page, with the site approval, PII masking and the
  unmask grant. The page title hides the account name unless an unmask grant
  holds. The Outlook Web MCP tools are an extra, cheaper path on your own
  signed-in tab (see [Web MCP](webmcp.md#outlook-on-the-web)). Agents use
  both.
- Text output is redacted (tokens, keys, emails, secret query values) and
  capped. Password and secret field contents are left out, and `fill` refuses
  those fields unless an unmask grant holds. Screenshots are not redacted: they
  show what is on the screen.
- `unmask` asks you, in a small extension popup window, to let the agent see
  real email addresses on one site. The popup shows the session, the origin,
  what the grant allows and the duration. It has Allow and Deny, and no button
  has focus. Deny, no answer in 60 seconds, a closed window, or a window that
  cannot open grants nothing, and the reply says which occurred. Only your click
  in that window grants. The agent cannot grant itself.
- While a grant holds, on that origin only and in that session's agent tab group
  only, email addresses show unmasked and `fill` may set a password or
  secret field. Tokens, API keys, JWTs and `password=` values stay masked.
- The grant ends at its time, on `unmask --off` (which ends the page grant and
  every iframe grant of the tab group), or when the tab group changes
  or closes. It never covers a mailbox origin or a browser-internal page. An
  extension that does not list `unmask` in its `pwExtVerbs` handshake refuses the
  verb at once.
- Each page reply under a grant starts with `### Unmask`, then
  `unmasked on <origin> until HH:MM (approved in the browser)`.
- A password fill into an iframe has its own grant. When the ref is `f<N>e<M>`
  and no grant holds for that iframe's origin, the browser asks you. The prompt
  names the iframe origin and the top page. Approving covers that origin only,
  not the top page or other origins, and a grant on the top page never covers
  an iframe. Each frame is also checked for protected sites and allowed sites on
  its own URL. A frame that fails is not read and shows `[not read: <reason>]`.
- `fill <ref> --credential pw/<site>/<name>` is the path where the agent never
  holds the password. You store it yourself with a hidden prompt, for example
  `dg credentials set pw/<site>/<name>`. The CLI sends only the name: no env
  variable, no stdin, no value argument. The extension refuses unless the name's
  `<site>` is the registrable domain of the page or iframe that holds the field,
  and the error names both sites. The field's page or iframe must be `https`, or
  `http` on `localhost`, `127.0.0.1` or `[::1]`; any other `http` page is refused
  before any ask or read. It then needs the unmask grant of that
  document, asked of you as for an iframe.

  To let one credential fill an iframe on another site, for example a
  password for `example.com` into the LastPass "Add password" panel on
  `lastpass.com` (a top page or an iframe), you list that site when you store it:
  `dg credentials set pw/example.com/login --meta fillSites=lastpass.com`.
  Use up to eight comma-separated registrable domains. Only `credentials set`
  takes `fillSites`; an intake request that carries it is refused, so an agent
  cannot choose it for a value you type. The daemon checks the target site
  before it sends any value, and refuses a site that is neither the bound site
  nor listed. For a listed site the browser asks you on every fill: "Fill the
  password for example.com into lastpass.com?", with `Password for`, `Fill into`
  and the page origin, or the iframe origin and the top page. A grant you gave
  earlier does not skip that question, and the answer stores no grant: it covers
  that one fill. A fill into the credential's own site keeps the usual rule: the
  page needs `unmask`, and an iframe asks once. Only then the extension asks dg daemon
  for that one value over the pairing link. The value goes to the page and is
  masked everywhere else. The reply says only `filled <field>`. See
  [ADR 0062](adr/0062-pw-ext-iframes-and-fill-from-a-stored-credential.md).
- A secret value never goes in argv. Use `fill <target> --value-env NAME` or
  `--value-stdin`. The value must have at least 4 characters. It is removed from
  all output, and the result says only `filled <field>`. Without a grant, the
  refusal names `pw --ext unmask`.
- If the dg session closes, or the CLI stops (Ctrl-C, SIGTERM or a closed
  socket), the request is canceled and nothing more runs.
- The only way to run agent JavaScript is `eval`, which needs a site you have
  already allowed. There is no `run-code`, and there are no pw flags besides
  `--tab`. `call` runs the site's own WebMCP tool code, so it
  is a write verb. See [Web MCP](webmcp.md) for its approvals.
- A page dialog never blocks a verb. When an agent tab starts to load, the
  extension puts a small shim over `alert`, `confirm` and `prompt` in that page.
  The shim answers each dialog at once: dismiss by default, or the one answer
  that `dialog accept` or `dialog dismiss` set. It keeps the last 10 dialogs.
  `dialog` shows the last one, and `snapshot` lists the ones not yet shown under
  `### Dialog`. Dialog text is page content and is redacted like other output.
  The shim never runs in a user tab, on a mailbox origin or on a browser page.
  When a tab leaves the agent's group or the session ends, the shim goes away,
  and that page keeps its native dialogs until it navigates.
  A dialog that opens while a page loads, before the shim is in place, shows
  in the browser as usual. A verb then stops after 15 seconds with an error
  that asks you to close the dialog. The page can read the answer text that
  `--text` sets, so `dialog accept --text` refuses a value the session filled
  as a secret. An extension that does not list `dialog` refuses the verb at once.
- `network` reads a small hook that the extension puts over `fetch` and
  `XMLHttpRequest` in the page's own context. The hook has the same life as the
  dialog shim: it goes in when an agent tab loads, never in a user tab, on a
  mailbox origin or on a browser page, and it goes away when the tab leaves the
  group or the session ends. It keeps the newest 100 calls of the page. A new
  page load starts an empty list, and calls that ran before the hook was in
  place are not in it. Run `open` on the same address to load the page again
  with the hook in place. It sees the top frame only, not frames and not
  service workers.
  - By default the output has no values. The address keeps the host, the path
    and the query parameter names. Path parts that look like generated ids show
    as `*`, and each query value shows as `*`. Only `action` and `app` keep
    their value, and only when it is a plain API name such as `FindConversation`.
    Headers show by name. A JSON body shows its keys and value types, with an
    array as `[n x <shape>]` and an id-like key as `*`. Any other body shows its
    content type and size. A path part that is a readable word, such as a
    name, still shows; only id-like parts are masked.
  - `--filter` matches the address as shown, so it cannot test for a hidden
    value. `--limit` keeps the newest N (default 50, at most 200). `--since <ms>`
    keeps calls that started after that time; each output ends with the time to
    pass next. `--since clear` empties the list.
  - `--values` shows header values, the full address and body text up to 8000
    characters each. The first `--values` on a site asks the human in the
    browser. The popup says that request and response values can hold personal
    or health data. One Allow lasts until the dg session ends or the human
    clicks Stop; it never asks again in that session. Deny, a closed window or
    no answer in 60 seconds refuses the verb with a message that names the
    popup. The grant is per origin until per-domain site keys land.
  - Even with `--values`, the hook never stores the value of `Authorization`,
    `Cookie`, `Set-Cookie`, `X-OWA-CANARY` or any header whose name holds auth,
    token, secret, key, session, canary, csrf, credential, pass, signature,
    jwt, dpop, bearer or assertion; such a header shows as `name (hidden)`. A JSON field or a form
    or query parameter whose name names a credential (password, token, secret,
    key, auth, session, cookie, code and similar) shows as `[redacted]`, with
    its whole nested value. User info in an address is masked too. All
    output goes through
    the same redaction as other `pw --ext` output, which masks held secrets and
    token patterns. Email addresses stay masked unless an `unmask` grant covers
    the site.
  - An extension that does not list `network` refuses the verb at once.
  - Outlook is not a mailbox origin, so `network` works there.
- One Allow per dg session and registrable domain (for example `live.com`)
  covers `network --values`, `storage --values`, `fetch` with a method other
  than GET or HEAD, `fetch --auth page`, and `credential save`. The popup says
  that values can hold personal or health data, that the agent can change data
  with the person's sign-in, and that saved values go to the credential store
  unseen. It never asks again in that session. It ends at the session end, on
  Stop or when you revoke the site.
- After that Allow, the network hook keeps the newest value of each sign-in
  header (`Authorization`, `X-OWA-CANARY` and similar) that the page sends to
  its own origin. It keeps them in a sealed closure that `network` cannot read.
  They are used only for `fetch --auth page` and `credential save --from
  header:`. A change of an account header such as `X-AnchorMailbox` drops them.
  A revoke of the site drops them too, and clears the captured requests of the
  open page. A page that the revoke does not reach, such as one that Back
  shows again, drops both before its next use. A page that was open before an
  extension update has no capture until it is reloaded.
  `fetch` does not follow redirects, so a sign-in header never goes to another
  origin.
- `credential save` reads a cookie through the browser's cookie API (so
  `HttpOnly` cookies work), a header from the sealed closure, or a storage key,
  and sends the value in a frame that only dg daemon reads. The daemon stores
  it encrypted as `pw/<registrable domain>/<name>` with metadata: site, source,
  capture time and expiry when known. The CLI gets only the name. The
  extension cannot read it back. `dg credentials exec` uses it without
  printing it.
- The extension asks for the `cookies` permission, so Chrome shows a new
  permission prompt once after this update.
- `console` adds a small wrapper to the page's own `console.warn` and
  `console.error` on the first call. It runs in the page's own context, stays
  for the life of the document, and sees only messages after that first call.
  Uncaught errors and unhandled rejections are captured from the same point.
- `upload` takes a regular file of at most 25 MiB from the working directory,
  the dg scratch directory or the dg demos directory, never from the home
  folder itself or a working directory with a hidden folder anywhere in its
  path. It refuses hidden files and folders, a file that is a symbolic
  link, folders, and a file that changes while it is checked. The CLI stages the bytes in the local dg daemon asset store
  before the request; the extension fetches them only for an `https:` page. The
  staged copy is deleted as soon as the extension fetches it, and also when the
  request is canceled, times out or fails.
- `tools` uses the WebMCP `document.modelContext` API, or the older
  `navigator.modelContextTesting` preview. With neither, it prints "This page
  exposes no WebMCP tools." Tool discovery and a tool call each have a timeout;
  the site's own tool code can keep running after it.
- `click`, `fill` and `press` send synthetic events. A page that checks for
  trusted input ignores them. `press` and `fill` set `key`, `code` and the
  legacy `keyCode`, `which` and `charCode` through the event constructor. The
  page script runs in the extension's isolated world, so it cannot patch
  those fields after the event exists. When the page does not cancel the key, `press`
  does the browser's default for Enter in a form field (it clicks the form's
  submit button, or submits the form), Enter or Space on a button, Tab and
  Shift+Tab, a plain character, Backspace and Delete in a text field. Other
  keys, such as Escape and the arrow keys, are events only. `press` refuses to
  edit an email or number field, because the browser hides its caret; use
  `fill` there.
- A CLI newer than a running dg daemon gets the daemon's validator error for
  `tabId` or a new verb until you restart the daemon with `dg daemon restart`.
- Firefox is not supported.

See [ADR 0035](adr/0035-pw-ext-real-browser.md),
[ADR 0041](adr/0041-pw-ext-unmask.md) and
[ADR 0046](adr/0046-webmcp-approvals-apart-from-pw-ext.md).

## Trusted input

`--trusted` is opt in, per call. Without it nothing changes and the extension never touches the debugger.

- The Chromium build lists `debugger` as a required permission, because Chrome does
  not allow it as an optional one. Store users see its warning on install and
  update. The guards are the per-call `--trusted` flag and the approval window
  below. A browser without the debugger API (Firefox) fails the flag with a clear
  error.
- The window asks "Allow real MOUSE input on <origin>?" or "Allow real KEYBOARD
  input on <origin>?" and names the agent, the session, the tab group, the origin
  and the debugging bar. One Allow covers every verb of that kind: mouse covers
  click, dblclick, hover and the wheel; keyboard covers type and press. You are
  asked once per kind, site and session. A page and an iframe of one origin are
  asked separately. A deny answers that real mouse (or keyboard) input on the
  origin was not allowed and that nothing was sent. `trusted --off`, `unmask --off` and closing the tab
  group end the approvals.
- One action attaches the debugger, sends mouse events, key events or typed text,
  and detaches. It uses nothing else of the debugger: no script evaluation, no
  network, no page data.
- A click is sent at the element's center in the top viewport. For an iframe the
  extension adds the position of each iframe on the way up, borders and padding
  included. It refuses an element that is not visible in the viewport after
  scrolling, an iframe that is scaled, rotated, skewed or zoomed by CSS, an
  iframe whose element moved or can no longer be told apart since the snapshot,
  and an iframe that a redirect could swap with an equal-sized sibling (such
  siblings are also read only for ordinary refs in `snapshot`). A
  selector must match one element, in the page or in open shadow roots together.
  Right before every mouse command it tests which element sits at the point,
  through open shadow roots, and sends nothing when it is not the target or
  inside it (`something covers the target`), or when it is an iframe, frame,
  object or embed, which would take the input.
- `type` and `press` go to the focused element. The extension follows the focus
  through iframes to the frame that holds it, runs that frame's site and
  protected-site checks, asks for keyboard input on that frame's origin, and
  checks the focus again, after the debugger attached and right before each
  command. It checks every frame on the way down before it probes it, reads
  closed shadow roots where the browser allows, and sends nothing when it cannot
  tell which frame holds the focus, when the frame list is incomplete, or when a
  shadow host hides its content. The recheck runs only before a press (mouse
  button, key down, typed text), never between a press and its release; if a
  later step is refused, the extension still sends the release and the reply
  says part of the input was sent.
- Before the attach and before every command the extension checks again that the
  tab is still the agent's, in its group and on its page, that the approval holds,
  that the frame is still allowed (protected sites, allowed sites), and that the
  request was not canceled.
- While another extension shows a frame on the page, for example a password
  manager's save prompt, Chrome refuses the debugger and `--trusted` answers that
  it sent nothing. Close that frame and run the command again.
- Chrome shows its "is debugging this browser" bar while the debugger is
  attached. That bar is Chrome's and cannot be hidden.

## Security

`pw-code` is a separate command so the `pw` allow rule does not cover it. Claude
asks for approval on every call. `dg doctor pw-code` warns when
`Bash(dg pw-code:*)` or the `Bash(dg:*)`
wildcard sits in `~/.claude/settings.json`.

## Check the setup

```sh
dg doctor pw pw-code
```

`dg doctor pw` also reports the extension pairing for `--ext`, as
information only.

## Remove the old ~/scripts copy

After one `dg install`, remove the pre-port copy:

1. Run `~/scripts/bin/pw kill-all` to stop old daemons.
2. Delete `~/scripts/bin/pw`, `~/scripts/bin/pw-daemon`, and `~/scripts/bin/pw-code`.
3. Delete `~/scripts/ai/skills/pw/`. Remove the `pw`, `pw-daemon`, and `pw-code`
   entries from `TOOLS` in `~/scripts/ai/build.ts`, then rebuild.
4. Delete `~/.codex/skills/pw` and `~/.config/opencode/skills/pw`.
   `dg install --skills-only --dest <dir>` installs the plugin copy.
5. Replace `Bash(pw:*)` in `~/.claude/settings.json` with
   `Bash(dg pw:*)`. Keep `Bash(playwright-cli *)` only if the
   legacy tool stays.
6. Optional: `~/.cache/playwright-cli/profiles` holds saved logins and stays
   valid. Delete it only to start clean.
