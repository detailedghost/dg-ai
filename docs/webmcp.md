# Web MCP

Web MCP lets an agent call the WebMCP tools of a page in your real browser,
such as the built-in `dg_` tools of a mail site, instead of clicking through
the page. It is a separate feature from browser control with
[`pw --ext`](pw.md#real-browser---ext). It has its own approvals and its own
revoke.

## How an agent reaches Web MCP

- `dg mcp` serves the `dg_` tools of your own open tabs as an MCP server
  on stdio. Each tool call goes through the dg daemon to the paired
  dg-ai-extension. It needs no pw --ext session and no agent tab group. It
  shows no driving ghost and asks no pw --ext site question.
- `dg pw --ext tools` and `dg pw --ext call <tool> <json-args>`
  still run a tool in a tab of the agent's own tab group, inside a pw --ext
  session.

### Which tabs `dg mcp` uses

- It looks only at tabs whose site an enabled built-in script or a running
  approved third-party script covers, such as a signed-in Outlook tab when the
  Outlook script is on. A third-party script counts only when the browser runs
  it, which needs a valid approval. A `http://localhost` or `http://127.0.0.1`
  script covers that host on any port. It reads the `dg_` tools those tabs expose. Site tools without
  a `dg_` name are left out.
- It never uses a tab in a private window, a discarded tab, or a browser page.
- It never opens, focuses, moves, groups or reloads a tab, and it adds no
  ghost or dialog hook to the page.
- When several tabs expose the tool, the call goes to the active tab of the
  focused window, else to the tab you used most recently.
- It looks at no more than 20 tabs per list or call, and lists no more than
  100 tools.
- Values the dg session filled or saved as secrets with pw --ext stay masked
  in what the agent sees.
- If no tab exposes the tool, the call fails and asks you to open the site in
  a normal tab.
- pw --ext snapshot, click and the other browser-control verbs still work only
  in the agent's own tab group. They are refused on your other tabs.

To write a script, or to install one from a paste, a file or a link, see
[Write and install Web MCP scripts](webmcp-scripts.md).

## Approvals

The pw --ext site allowlist does not gate Web MCP. Each tool has an approval
class:

| Class | Tools | What happens |
|---|---|---|
| `area` | `dg_` tools that read one area of a site. Mail is `dg_outlook_list` and `dg_outlook_search`; mail-body is `dg_outlook_read` | Asks once; the Allow holds for that MCP session, site and area, so it covers every tool of the area |
| `session` | `dg_` tools that change little, such as `dg_outlook_move` | Asks once; the Allow holds for that MCP session, site and tool |
| `each` | send, delete, reply, forward, event changes, unknown `dg_` tools, third-party tools, and any tool without a `dg_` name | Asks every time |

- The approval popup names the tool, the site, the agent and the arguments.
  For a `dg mcp` call it also names the tab title. On a mail site the
  title is masked, so no subject line shows.
  Deny, no answer in 60 seconds, or a closed window runs nothing.
- A site is the scheme and registrable domain, the same key that the pw --ext
  allowlist uses, so one grant covers `outlook.live.com` and `mail.live.com`.
  Behind the Defender proxy the site is the full `.mcas.ms` host, so a grant
  for `outlook.cloud.microsoft.mcas.ms` covers no other proxied app. A grant is not tied to a tab group.
- One mail `area` grant lets the agent list and search mail on that site. It
  does not cover message bodies. The mail-body area asks apart, also when a
  mail grant holds. The popup says what each grant covers.
- On a mailbox tab, only the enabled built-in `dg_` tools for that site run.
  Other tools are refused or left out of `tools`. The signed-in Proton Mail
  tab is the mailbox tab: pw --ext shows it with no address or title and
  refuses `snapshot`, `click`, `fill` and the other page verbs. Outlook is not
  a mailbox tab.
- `tools` asks nothing. It shows the tool list of any page in the agent's
  group, also a page the tab reached by a link or a redirect. The
  `dg mcp` list also asks nothing. It shows only the `dg_` tool names and
  descriptions, not your tab titles or addresses.
- The MCP session is the dg session that `dg mcp` is paired with. A
  `session` grant holds for repeat calls in that dg session and ends when the
  session ends.

## Scope and Remember

The popup of a `session` or `area` tool has two selects at the foot. They are
the same as in the [site popup](pw.md#scope-and-remember). Scope is "This
session" or "All agent sessions". Remember is "Until this session ends" or "30
days". The default is this session, until it ends.

- This session, until it ends: the grant ends when the MCP session ends.
- This session, 30 days: the grant holds for that site and tool, or site and
  area, for this folder and agent group for 30 days. The pair is off when the
  session has no group key.
- All agent sessions, until it ends: every agent may use the grant while this
  session lives.
- All agent sessions, 30 days: every agent may use the grant for 30 days, also
  after a browser restart. Use does not extend it.
- Deny can carry a reason. The agent sees it in quotes at the end of the
  refusal. See [the deny reason](pw.md#scope-and-remember).
- An `each` tool never shows the selects and never stores a grant.
- Revoke a remembered grant in Grants, under the "⋯" menu of the toolbar
  popup, or in Options. The next call asks again.
- Remembered grants live in the extension's `storage.local`, each one signed
  with the extension's HMAC key from IndexedDB. Each record also carries a
  random nonce that must still be in the extension's own IndexedDB. A record
  with a bad or missing signature, a revoked nonce, or a past expiry grants
  nothing, so a revoked grant cannot be written back.
- Removing the extension or clearing its data removes them.

## Outlook on the web

Two built-ins serve Outlook: Outlook mail and Outlook calendar. Both are on by
default and each has its own toggle in the Options MCP tab. An install that kept
Outlook mail off under the old default gets it switched on once, at the first
start after the update; a later off choice stays. Outlook calendar is new, so it
simply starts on. Both run on `outlook.live.com`, `outlook.office.com`,
`outlook.office365.com` and `outlook.cloud.microsoft`, and on the Microsoft
Defender for Cloud Apps proxy form of each, such as
`outlook.cloud.microsoft.mcas.ms`. The tools call the page's own origin, so
they go through the proxy. They are added when the page has no WebMCP tools of
its own:

pw --ext fully controls Outlook pages, like any other page: the site approval,
PII masking and the unmask grant apply, and the title hides the account name
unless an unmask grant holds. The Web MCP tools are an extra, cheaper path:
they run on your own signed-in Outlook tab, through the Web MCP bridge, with
the Web MCP approvals above, and return compact JSON in place of page
snapshots. Agents use both. PR #210 lets Web MCP reach any of your tabs, not
only agent tabs.

| Tool | Class | What it does |
|---|---|---|
| `dg_outlook_list` | `area` (mail) | Newest messages of a folder: id, sender address, date, read, flagged. Subject and preview are masked |
| `dg_outlook_search` | `area` (mail) | The same fields for the messages whose subject holds the query text, ignoring case, in the six distinguished mail folders. A folder that fails shows in an `errors` list of `{folder, error}` entries |
| `dg_outlook_read` | `area` (mail-body) | One message with its subject and its body as plain text, body capped at 50,000 characters and shortened with `truncated: true` when the answer would not fit the output limit; the read state does not change |
| `dg_outlook_mark_read` | `session` | Marks messages read or unread |
| `dg_outlook_flag` | `session` | Flags or unflags messages |
| `dg_outlook_move` | `session` | Moves messages to a folder by its distinguished id or exact name |
| `dg_outlook_archive` | `session` | Moves messages to Archive |
| `dg_outlook_draft` | `session` | Creates a draft with To, optional CC and BCC, subject and text or HTML body |
| `dg_outlook_update_draft` | `session` | Replaces only supplied fields of an existing draft |
| `dg_outlook_inspect_draft` | `area` (mail-body) | Counts recipients and attachments. With `preview`, reads the subject, plain body and change key together |
| `dg_outlook_list_signatures` | `session` | Lists saved roaming signature names |
| `dg_outlook_add_signature` | `each` | Adds a roaming signature without setting a default |
| `dg_outlook_apply_signature` | `session` | Appends a saved signature by name |
| `dg_outlook_prepare_upload` | `session` | Returns a temporary file input selector for one draft |
| `dg_outlook_attach_file` | `session` | Attaches the staged file or appends it as an inline image |
| `dg_outlook_attach_message` | `each` | Attaches an original Outlook message from the same mailbox |
| `dg_outlook_send_draft` | `each` | Sends the inspected version with explicit confirmation |
| `dg_outlook_delete` | `each` | Moves messages to Deleted Items, never a permanent delete |
| `dg_outlook_reply` | `each` | Sends a plain-text reply or reply to all |

### Working with a saved draft

Use `dg pw --ext tools` on the Outlook tab for the argument schemas. Keep the
draft closed in other editors. Create it with `dg_outlook_draft` and use the
returned `id` for subsequent calls. Supply `to`, `subject` and `body` on
creation. The limit across `to`, `cc` and `bcc` is 50 addresses. Use an empty
array to clear a group on update. A body defaults to text. Use
`"format":"html"` for a trusted HTML fragment. Replacing a body also replaces
inline markup and signatures, so do that before appending either.

For signatures, call `dg_outlook_list_signatures` with `{}`. Add a new one with
`name`, `body` and optional `format`. Apply one with `id` and the exact `name`.
These calls require authenticated Outlook Cloud Settings for the active
mailbox. A managed signature inserted by the compose UI can differ from the
saved list. Creating a draft through the service does not run that UI.
Applying a signature keeps any existing content. Avoid concurrent changes to
signature settings because Outlook saves the content and list separately.
A Web Lock coordinates saves by these tools on the same origin. Outlook's own
settings UI and other clients can still overwrite the list between requests.

To attach a file, run these commands in the same tab. Substitute the draft
id and the selector returned by the first call.

```sh
dg pw --ext call dg_outlook_prepare_upload '{"id":"DRAFT_ID"}'
dg pw --ext upload '#RETURNED_SELECTOR' example.eml
dg pw --ext call dg_outlook_attach_file '{"id":"DRAFT_ID","selector":"#RETURNED_SELECTOR"}'
```

Each input expires after two minutes or one use. A new preparation replaces
it. The usual upload path checks and 25 MiB limit apply. File data stays out of
the 16 KiB call arguments. For PNG, JPEG, GIF, BMP or WebP, add `"inline":true`
to the last call to append a CID image. For an original mailbox item, skip
upload and call `dg_outlook_attach_message` with `id` and a `messageId` from
list or search. Check the draft before retrying any interrupted operation.

Use `dg_outlook_inspect_draft` with `"preview":true` to review the subject,
plain body and counts together. Only a complete preview returns a `changeKey`.
Check the draft in Outlook if the preview is truncated. Only `dg_outlook_send_draft` sends a saved draft.
It requires `id`, `changeKey`, `"confirm":true` and browser approval each time.
Use `dg_outlook_delete` to discard a draft to Deleted Items.

The compose contracts have been checked against the web client and synthetic
fixtures. Live tenant behavior remains unverified.

### Outlook calendar

The Outlook calendar built-in adds these tools:

| Tool | Class | What it does |
|---|---|---|
| `dg_outlook_calendar_list` | `area` (calendar) | Events between two ISO dates, earliest first: id, subject, start, end, location, organizer, isAllDay, myResponse. A date without a time means local midnight. An optional `calendar` names another calendar |
| `dg_outlook_calendar_search` | `area` (calendar) | The same fields for the events whose subject or location holds the query text, ignoring case. It scans the first 200 events of the range and sets `incomplete` when it hit that cap |
| `dg_outlook_calendar_read` | `area` (calendar-body) | One event with required and optional attendees, at most 100 of each, and a plain-text body, capped like `dg_outlook_read` |
| `dg_outlook_calendar_create` | `session` | Creates an event; sends invitations only with `sendInvitations: true`, and a call that does asks every time. An all-day event uses days in your time zone |
| `dg_outlook_calendar_update` | `session` | Changes the given fields of an event; sends updates only with `sendInvitations: true`, and a call that does asks every time |
| `dg_outlook_calendar_respond` | `each` | Accepts, tentatively accepts or declines an invitation; sends the response unless `sendResponse` is false |
| `dg_outlook_calendar_delete` | `each` | Moves an event to Deleted Items; `cancel: true` sends a cancellation to the attendees. Never a permanent delete |

Teams meeting links are not supported. A date range is at most 366 days.

- The tools call the Outlook web service from the page with the sign-in
  headers that the page itself sends. Those headers stay in the page and never
  reach the extension background, the agent or a log.
- List and search never show a subject or a preview. Subject and body text
  show through `dg_outlook_read` or a requested draft preview, behind the mail-body approval.
- Sender and recipient fields hold addresses only. The extension masks them
  unless an unmask grant holds. Write tools echo only counts and ids.
- A write tool on several ids reports each id apart. When some ids are stale,
  it acts on the others and returns their ids with an `errors` list of
  `{id, error}` entries, where `error` is the Outlook response code only. It
  fails as a whole only when no id worked.
- Each signed-in account of a browser profile has its own service endpoint
  (`/owa/<n>/service.svc`). The tools keep the sign-in headers of each
  endpoint apart and call only the endpoint of the tab's own account (the
  `<n>` in `/mail/<n>/`, `/calendar/<n>/` and the other routes). A call that
  waited in the queue while the tab switched account is not sent.
- An id list holds at most 50 ids, and `limit` is at most 50. At most 4
  calls run at once in a tab.
- A tool that runs before the page has sent its first service call waits up
  to 10 seconds and then fails with "Outlook is still loading; retry.".
- A failed call of an enabled built-in `dg_` tool shows the agent the tool's
  own error, with addresses masked. This lets the agent tell a retry ("Outlook
  is still loading; retry.", "Outlook refused the request (429)") from bad
  input. The rule follows the built-in ownership check, not the mailbox rule.
  On the Proton Mail mailbox tab, any other page error shows a fixed failure
  text.

## Revoke

The toolbar popup menu (the "⋯" button) opens a Grants view with a Back button. It lists each active session
grant (session, site, tool), each shared grant (all sessions, until the
granting session ends) and each remembered grant (site, tool, expiry date), with a Revoke button per grant and a Revoke all button. Revoke all also clears the plain site allows and the values, unmask, iframe password and trusted input approvals of every session, and the kept group lists, so running agents ask again. A mail area
grant shows as "mail (list and search)", and a mail-body area grant shows as
"mail-body (read message bodies)". In the Options MCP tab, each script row
lists the grants for its own tools and sites, with an info button that says in
plain words what the grant allows, and a Revoke button. Only the extension's
own popup and Options pages can list or revoke grants.

pw --ext Stop, on the ghost or in the toolbar popup, ends browser control
and the Web MCP calls of that dg session, also `dg mcp` calls on your own
tabs. It does not revoke Web MCP grants. They stay until the session ends or
you revoke them.

See [ADR 0046](adr/0046-webmcp-approvals-apart-from-pw-ext.md),
[ADR 0047](adr/0047-webmcp-area-approval-class.md) and
[ADR 0048](adr/0048-outlook-mail-webmcp-tools.md).
