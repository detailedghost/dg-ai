# Real browser with `--ext`

`dg pw --ext <verb>` acts on the agent's selected tab in the human's real
Chromium browser through the paired dg-ai-extension. Run one verb per Bash call.
Your tabs sit in one tab group of their own. You see and act only on tabs in that
group, until the human hands you a tab from the extension popup.

## Save tokens

1. Run `pw --ext tools` first. If the page has a WebMCP tool that fits the task,
   use `pw --ext call <tool> <json-args>` before `snapshot` or `eval`. One tool
   call replaces many clicks and snapshots. A `snapshot` of such a page ends with
   a `### WebMCP` line that names its tools.
2. Otherwise take one `pw --ext snapshot` and act on its refs (`e4`) or on a
   narrow CSS selector. Do not take a new full snapshot or a screenshot after
   every step.
3. To test a selector, run `pw --ext count <selector>`. It changes nothing.
   Never test a selector with `click`, `fill` or `upload`: one match acts at once.
4. Use `pw --ext current` and `pw --ext selection` for small reads. Use
   `pw --ext --raw eval "<expression>"` to read one JavaScript value. It prints
   only that value: the lines under `### Result`, with the heading and any
   later page status left off. Use `pw --ext tabs` to list your tabs.
5. Take a screenshot only for a visual check. Images cost far more than text.

## Verbs

| Verb | Kind | Effect |
|---|---|---|
| `current` | read | URL and title of the agent's selected tab |
| `tabs` | read | The tabs in the agent's group, the selected one marked |
| `snapshot` | read | Accessibility tree with refs, and visible text, on stdout. `--depth N` keeps the first N levels of the tree (0 keeps all) |
| `screenshot` | read | Visible part of the tab, saved to `dg stash pw`; brings the tab to the front first |
| `selection` | read | Selected text |
| `console` | read | Errors and console warnings since the first `console` call |
| `tools` | read | Web MCP bridge: WebMCP tools of the page: name, description, input schema |
| `count <ref or selector>` | read | How many elements match, with tag, type, id and name for each. Test a selector with it before `click`, `fill` or `upload` |
| `storage [local\|session] [--keys] [--key <k>] [--values]` | read | Storage keys with type, length and JSON shape. No values unless `--values` |
| `fetch <path\|url> [--method M] [--json <body>\|--body-stdin] [--header N:V]... [--auth page] [--values]` | write | One same-origin request from the agent tab; `--auth page` uses the page's sign-in without showing it |
| `credential save <name> --from cookie:<n>\|header:<n>\|local:<k>\|session:<k> [--path a.b]` | write | Saves a sign-in value to the credential store as `pw/<site>/<name>`, never shown |
| `network [--filter <text>] [--limit N] [--since <ms>\|clear] [--values]` | read | The page's fetch and XHR calls: method, address with query values removed, status, header names, JSON key structure. No values unless `--values` |
| `open <url>` | write | Opens an http or https URL in the selected tab, or in a new tab when the agent has none |
| `new [url]` | write | Opens a new tab in the agent's group and selects it; with no URL it opens a blank tab |
| `select <tabId>` | write | Makes a tab of the group the selected tab |
| `close [tabId]` | write | Closes a tab of the group; the selected tab by default |
| `close --group` | write | Closes every tab of the group and keeps nothing for the next session |
| `groups` | write | Lists the groups that older versions of the extension kept after a session ended, as JSON lines: `groupKey`, `title`, `tabs`, `parkedAt` |
| `close --kept <groupKey>` or `close --kept --all` | write | Closes one kept group, or all of them. A group a live session holds stays |
| `click <ref or selector>` | write | Clicks one element |
| `fill <ref or selector> <text>` | write | Sets one text field, or a date or time field (`date` as `YYYY-MM-DD`, `time` as `HH:MM`, plus `datetime-local`, `month` and `week`), or picks one `<select>` option by value, then label, then case-insensitive label. A multi-select is refused |
| `press <key>` | write | Presses a key on the focused element, or on the page when nothing has focus: `Enter`, `Escape`, `Tab`, `ArrowDown`, `Backspace`, a plain character such as `a`, or a chord such as `Shift+Tab` or `Control+a`. Enter in a form field submits the form when the page does not handle the key |
| `fill <ref or selector> --value-env NAME` | write | Sets a password or secret field from your environment variable `NAME`. Needs an `unmask` grant |
| `fill <ref or selector> --value-stdin` | write | Same, but reads the value from stdin. Needs an `unmask` grant |
| `fill <ref or selector> --credential pw/<site>/<name>` | write | Fills a password from a stored credential. The agent sends only the name and never holds the value. The credential's site must equal the field's own site, and the field's page or iframe needs an unmask grant, which the browser asks for |
| `click`, `dblclick`, `hover <ref or selector>`, `mousewheel <dx> <dy> [--on <ref or selector>]`, `type <text>`, `press <key>` with `--trusted` | write | Sends real mouse and keyboard input (`isTrusted` is true) through the browser's debugger, for a page that ignores synthetic events. The browser asks you once per site and session for real mouse input (click, dblclick, hover, wheel) and once for real keyboard input (type, press); Chrome shows a debugging bar for the moment each action takes. `fill`, `check`, `uncheck` and `drag` do not take it |
| `click`, `dblclick`, `hover` with `--trusted --at <x>,<y>`; `mousewheel <dx> <dy> --trusted --at <x>,<y>` | write | Aims real input at a point instead of an element, in CSS pixels of the top viewport, for a control the page draws with no addressable element. `--at` needs `--trusted` and takes no ref or selector. The reply names what is at the point (tag, id, role and label only). A point outside the viewport, or over an iframe, frame, object or embed, is refused, and so is the untargeted wheel when its point is over one. The point is tested again before every command. `screenshot` prints the scale between its image pixels and these CSS pixels |
| `trusted --off` | write | Ends the trusted-input approvals of the tab group |
| `pick <ref or selector> <option text> [--trusted]` | write | Chooses an option of an ARIA combobox (types the text, opens the list, clicks the option; exact name first, then case-insensitive) or of a native `<select>` |
| `unmask [--minutes N]` | write | Asks the human, in a browser popup, to unmask the selected tab's origin for `N` minutes (1 to 60, default 15). `unmask --off` ends it |
| `upload <ref or selector> <file>` | write | Sets one file on a file input of an https page. On a drop zone or a text field it drops or pastes the file instead |
| `call <tool> <json-args>` | write | Web MCP bridge: runs one WebMCP tool; `json-args` is a JSON object |
| `dialog` | write | Shows the page's last `alert`, `confirm` or `prompt`, how it was answered, and the answer set for the next one |
| `dialog accept [--text <answer>]` | write | Accepts the next dialog on the page; `--text` answers a `prompt` |
| `dialog dismiss` | write | Dismisses the next dialog on the page |
| `go-back`, `go-forward`, `reload` | write | Moves the selected tab one history entry back or forward, or reloads it |
| `hover <target>`, `dblclick <target>` | write | Moves the pointer over one element, or double-clicks it |
| `drag <from> <to>` | write | Drags one element onto another |
| `mousemove <x> <y>`, `mousewheel <dx> <dy>` | write | Moves the pointer to viewport coordinates, or scrolls the wheel at the pointer |
| `mousedown [button]`, `mouseup [button]` | write | Presses or releases `left`, `middle` or `right` at the pointer |
| `check <target>`, `uncheck <target>` | write | Sets one checkbox or radio button |
| `type <text> [--submit]` | write | Types text key by key into the focused element; `--submit` presses Enter after it |
| `keydown <key>`, `keyup <key>` | write | One key down or up event |
| `tab-select <tabId>` | write | Makes a tab of the group the selected tab |
| `resize <width> <height>` | write | Resizes the window of the agent's tab, 200 to 10000 per side; refuses when that window also holds the human's tabs |
| `eval <expression>` | write | Runs one JavaScript expression in the page. `dg pw --ext --raw eval "<expression>"` prints only the value. Refuses a site that is not allowed, with no popup |
| `localstorage-set\|delete\|clear`, `sessionstorage-set\|delete\|clear` | write | Writes the page's storage: `set <key> <value>`, `delete <key>`, `clear`. Refuses a site that is not allowed, with no popup |

## Rules

- `--ext` gives you the agent's tab group. The first verb on a new site in a
  session, `open` and `new` too, asks the human in a popup to allow that site
  for the session. A site is a registrable domain with its scheme and any
  non-default port: one Allow on `login.live.com` covers `outlook.live.com` too,
  but `a.github.io`, `b.github.io` and `example.com:8080` ask apart. IPs,
  `localhost` and single-label hosts ask per origin, port included. Ask for sites only as the task needs them; a denied
  site touches no page. Do not retry a denied site in a loop. Act only on what
  the human asked for.
- The site popup also offers "Allow read-only": for this session the agent may
  use the site only with `open`, `new`, `current`, `snapshot`, `screenshot`,
  `selection`, `console`, `count`, `network` and `storage`. `network --values`
  and `storage --values` ask their own popup. Verbs such as `click`, `fill`,
  `fetch`, `reload`, `go-back` and `go-forward` ask the human again for a full
  Allow. `eval` and the storage writes refuse with no popup until the site has a
  full Allow. `count` on an iframe ref (`f1e1`) also needs a full Allow on the
  site of that iframe. Verbs that only manage your own tabs, such as `tabs` and
  `close`, still run, and `tools` and `call` keep their own rules. A verb that
  needs full access and shared a popup with a read verb can end with `The person allowed
  read-only access; the agent may not use <site>. Nothing ran. Read-only verbs
  still run.` Do not retry the blocked verb. Approve the sites before you go
  away: a popup nobody answers fails the verb after 60 seconds.
- Each dg session has its own tab group in the human's last used window; new
  tabs open in the background. The extension closes the group when the session
  ends, and after 60 minutes with no agent or human activity in it. It closes
  only the tabs the agent opened; any other tab leaves the group and stays open. Do not rely on the
  tabs after a long pause: the next `dg pw --ext open` starts a new group. When
  the task is done, run `dg pw --ext close --group`. Groups that older versions
  kept are closed after 7 days. To clear them sooner, run
  `dg pw --ext groups`, then `dg pw --ext close --kept <groupKey>` or `--all`. The first visit to each new site opens the allow popup. The
  popup offers "Allow (PHI: no page reads)": a site allowed that way refuses `snapshot`,
  `screenshot` and the other page data verbs for as long as the grant lasts, except where "Everything" is on in the toolbar popup. These are `snapshot`, `screenshot`, `selection`, `console`, `count`, `network`, `storage`, `fetch`, `call`, `tools`, `eval` and a `dialog` read. `screenshot` also refuses a page that has a frame on a PHI site. Its other replies show the tab
  number and the origin only: a title, a full address, a dialog message and an element name read
  `(hidden: PHI site)` or give a role. A site in `pw.phi_sites` does the same for good. On such a page a target may not search by text, label, name or value. It must be a ref, `getByRole('role')`, `getByTestId('id')` (both for `click`, `fill` and `upload` only) or a CSS selector of tags, `#id`, `.class`, `:first-child`, `:nth-child(n)` and `[id|name|type|role|data-testid=value]`; every other form is refused with one text that does not say if the text is on the page. `pick` is refused, `fill` into a select is refused, and `check`, `uncheck`, `localstorage-delete` and the clears do not say what was there. A ref comes from `snapshot`, which a PHI page refuses, so an agent there acts with ids, classes, tags and test ids, and a page without them cannot be acted on. In local mode the refused verbs are `snapshot`, `screenshot`, `eval`, `run-code`, `console`, `network`, `pdf` and the storage and cookie get and list verbs; the same target rule applies to `click`, `dblclick`, `hover`, `fill`, `check`, `uncheck` and `drag`, `select` is refused, `tab-list` and the other tab verbs list the tab number and the origin with `(hidden: PHI site)` in place of the title, and a driver error reads `(details hidden: PHI site)`. Local mode checks the address of the current page only, and of its opener for a blank popup, so a listed frame, a `blob:` page, `route`, a download and `run-code` are not covered yet. `press`, `keydown`, `keyup` and `type` name no role, `press Tab` does not say where the focus moved but `press Tab` then `type` can still tell which control has it, and `mousemove`, `mousedown`, `mouseup` and `mousewheel` name no tag. `eval` and the storage writes never open the
  popup; on a site that is not allowed yet they refuse, so run a navigation or
  read verb first.
- Each agent tab shows an "Agent is driving this tab" banner with a Stop button.
  The toolbar popup has the same Stop for each session that drives tabs.
  If the human clicks Stop, every verb fails with an error that names Stop.
  Stop then: do not retry, and tell the human the session lost control.
- Each dg session has its own tab group. The CLI picks the session from
  `--session <id>`, then the `DG_SESSION_ID` environment variable, then the one
  session registered for the working directory. Under `--ext`, `--session` takes
  a dg session id, not a pw browser session name.
- Every verb acts on the agent's selected tab. `--tab <id>` targets one tab of
  If the human closes the last tab of the agent's group, every verb fails the same way
  with an error that says the last tab was closed. Treat it the same: do not retry.
  Closing any other tab ends nothing.
  the group once and leaves the selection alone. It cannot go with `tabs`,
  `new` or `select`, and it cannot go with a tab id on `close`.
- A tab outside the agent's group is refused, including the human's own tabs and
  the tabs of other agents. If the human closes or moves the selected tab, run
  `pw --ext tabs`, then `pw --ext select <id>`.
- A group holds at most 200 tabs. `new` and a first `open` stop at that limit.
- `screenshot` brings the tab to the front and leaves it there.
- `press` acts on the focused element. `fill` focuses its field, so to submit a
  search box run `pw --ext fill <ref> "<text>"`, then `pw --ext press Enter`.
  The keys are synthetic events: a plain character or `Backspace` edits a text
  field, `Tab` moves focus, and Enter or Space on a button clicks it. A chord
  with `Control`, `Alt` or `Meta` sends the events only. `press` does not type
  into a password or secret field; use `fill --value-env` there. It does not
  edit an email or number field, whose caret the browser hides; use `fill`.
- Refs such as `e4` come from the last `--ext snapshot` on that tab. A CSS
  selector must match exactly one element.
- The first `console` call on a tab starts capture. Call it again later to see
  errors and warnings.
- `upload` takes a regular file of at most 25 MiB from the working directory,
  the dg scratch directory or the dg demos directory. No hidden files, no
  symbolic link as the file, and not from the home folder itself.
- `call` runs the site's own code. Treat it like a click.
- `tools` and `call` are the Web MCP bridge, not browser control. The site
  question above does not gate them. `call` asks a Web MCP approval in the
  browser instead: a read-only `dg_` tool runs at once, a `session` tool asks
  once per session, site and tool (the human can also remember it for 30 days),
  and any other tool asks every time. Stop does not revoke a Web MCP grant; the
  human revokes those in the toolbar popup. To add a script that gives a site
  `dg_` tools, see `docs/webmcp-scripts.md`.
- On Outlook on the web (also behind the `.mcas.ms` proxy) `tools` lists mail
  tools (`dg_outlook_list`, `_search`, `_read`, `_draft`, `_reply` and more) and
  calendar tools: `dg_outlook_calendar_list`, `_search` and `_read` read; `_create`
  and `_update` change an event and notify no one unless `sendInvitations` is true;
  `_respond` and `_delete` ask every time because they reach other people. Dates
  are ISO. Run `tools` for the exact arguments.
- Page dialogs never block you. Each `alert`, `confirm` and `prompt` in your tab
  is answered at once: dismissed by default. To accept one, run
  `pw --ext dialog accept [--text <answer>]` first, then do the action again.
  The answer is used once, and a new page starts again at dismiss. `dialog`
  shows the last dialog, and `snapshot` lists new ones under `### Dialog`. If a
  verb stops with "It may show a dialog", ask the human to close it.
- `network` shows the shape of the page's API calls, never values. Use it to
  learn endpoint names, header names and JSON keys. To see only new calls, run
  `pw --ext network --since clear`, do the action, then `pw --ext network`.
  Calls from before the page loaded in your tab are not listed; `open` the same
  address to load it again. `--values` asks the human once per site and
  session. Ask for it only when the shape is not enough. Sign-in headers,
  cookies and secrets stay masked even then.
- To call a site's API with the person's sign-in, use
  `pw --ext fetch /path --auth page`. To use a sign-in value outside the
  browser, run `pw --ext credential save <name> --from header:Authorization`
  (or `cookie:`, `local:`, `session:`), then
  `dg credentials exec pw/<site>/<name>=TOKEN -- <command>`. The dg daemon
  runs the command, the value is only in its environment, and its output is
  scrubbed. The command gets no stdin. It runs only a command that the human
  listed in the dg `exec-allowlist` file; never edit that file yourself. You never see the value, and you must
  not try to print or transform it. These ask the human once per site and
  session.
- Browser settings pages, extension pages, private windows and the signed-in
  Proton Mail tab are refused. Ask the human to hand you a web page tab.
  `tabs`, `new` and `close` still work when the selected tab is a settings page,
  and `open` navigates it to a web page. `tabs` hides the URL and title of those
  tabs. The Proton Mail tab is never read, closed or navigated.
- Without a grant, `fill` refuses passwords and secrets. To get real email
  addresses or a secret fill, run `pw --ext unmask [--minutes N]` and tell the
  human to click Allow in the popup. User names are not masked. Deny, no answer
  in 60 seconds, a closed window, or a window that cannot open grants nothing;
  the reply says which. You cannot grant it yourself. Ask only when the task
  needs it.
- A grant covers one origin, in your tab group only, until its time, until
  `pw --ext unmask --off`, or until the tab group changes or closes. It never
  covers a mailbox or a browser-internal page. Run `unmask --off` as soon as you
  finish. Tokens, API keys, JWTs and `password=` values stay masked.
- Each reply under a grant starts with `### Unmask` and
  `unmasked on <origin> until HH:MM (approved in the browser)`.
- Never put a secret in argv. Use `fill <target> --value-env NAME` or
  `--value-stdin`. These work only on a password or secret field, with a value
  of at least 4 characters. The result says only `filled <field>`, and later
  output of the session masks the value.
  An extension that lacks `unmask` refuses the verb at once.
- Output is redacted and capped. Screenshots are not redacted.
- Ctrl-C on the CLI cancels the request.
- `--ext` runs no agent code. On a failure, run `dg doctor pw`.
- An extension older than the one that ships tab groups is refused with the
  update text. Update the extension, reload it, and reconnect the session. A
  running dg daemon older than the CLI answers a `--tab` or a new verb with its
  own validator error until you restart it.
- After an extension reload, run `pw --ext new` again. The reload clears the
  agent's tab binding.

## Web MCP bridge

`tools` and `call` use Web MCP approvals, not the site question. A PHI site still refuses both.

## PHI allowance

The person can allow PHI use for one origin in the extension popup: "Recording and prototypes only", or "Everything". You cannot give, widen or extend it. A refusal that tells you to ask the person means the popup is the only way. Under "Recording and prototypes only" you still cannot read the page, its titles or its values, and the reply says so. Under "Everything" the site acts like a site that is not PHI, and the `### Page` block shows `PHI allowance: everything (set by the person)`. It ends when the person turns it off, when the browser restarts, on Stop or Revoke, when any session ends and when the extension reloads; a reply that was still running then is dropped. A site that the person flagged stays PHI for every session until the browser restarts: reads, titles, addresses and element names stay refused or hidden there in a new session too, whatever Allow you were given, and ending your session does not clear it. Only "Everything" in the popup lifts it. Do not retry a refused read.
