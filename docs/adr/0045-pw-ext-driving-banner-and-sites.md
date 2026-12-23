# pw --ext: an "Agent is driving" banner with Stop, and a site allowlist per session

Status: Accepted (implemented)
Date: 2026-11-13
Topic: Skills
Amended 2026-12-07: a site Allow can also last 30 days, for a folder and agent group or for every agent, and the person can revoke it; see [ADR 0065](0065-site-and-web-mcp-prompts-offer-scope-and-remember-and-the-person-can-revoke.md).

## Context

- Since the 2026-11-05 amendment of [ADR 0035](0035-pw-ext-real-browser.md),
  passing `--ext` is the grant. The browser asks for no approval per call.
- The person at the browser cannot see which tabs an agent drives, and has no
  way to take control back other than closing the tab group.
- An agent can open and act on any site. The person has no say per site.
- The person must be able to end a session's control at once, and a page
  script must not be able to do that for them or read the control.

## Decision

The worker shows an "Agent is driving this tab" banner with a Stop button in
each agent tab (`pwExtBanner` in `pkg/extension/lib/features/pw-ext-banner.ts`).
It runs in the extension's isolated world and puts its text in a closed shadow
root. The banner follows the same lifecycle as the dialog shim of
[ADR 0044](0044-pw-ext-dialogs.md) in `pkg/extension/lib/background/dialog-shim.ts`.
Only a trusted click on Stop sends a message to the worker. The worker accepts
it only from this extension and from a tab. It then stops the session that owns
the tab's group (`stop` in `pkg/extension/lib/background/pw-ext.ts`). Stop marks
the session stopped in `storage.session`, ends its verbs in flight, drops its
unmask and `dg_` grants and allowed sites, and forgets its agent tab record,
which removes the shim and the banner. Each later verb of that session fails
with an error that names Stop, until a new dg session starts.

The first verb on a new http or https origin in a session asks the person in
the approval popup of `pkg/extension/lib/background/approval.ts` to allow that
origin for the session. `open` and `new` ask for their target origin. Reads and
writes both need an allowed origin; `tabs`, `select` and `close` do not. Allowed
origins live per session in `storage.session`
(`pkg/extension/lib/background/session-control.ts`) and end with the session.
The mailbox guard runs first and does not change.

## Consequences

- **Good:** the person sees each agent tab and can end the session's control
  with one click.
- **Good:** the person decides, per site and per session, where an agent may
  read or write.
- **Bad:** the agent waits for a popup on each new site. A long task across
  many sites asks many times.
- **Bad:** a page can remove the banner element from its DOM. The worker shows
  it again on the next load or verb sync. A page cannot press Stop or read the
  banner text through the closed shadow root.
- **Bad:** work that a stopped verb already started in the page, such as a
  click, can still finish; only its result is dropped.
- **Bad:** while a page shows its own modal `<dialog>`, the rest of the page,
  the banner too, is inert, so Stop cannot be clicked until the modal closes.
  Closing the tab or its group still takes the tab back.
- **Bad:** a mailbox tab gets no banner, because the worker never injects into
  a mailbox origin. Only the WebMCP verbs that the mailbox guard lets through
  run there.
- **Neutral:** a Stop holds until the browser ends, so a session id that
  reconnects stays stopped. A new dg session has a new id.
- **Neutral:** no settings page; the allowlist lives only for the session.

## Diagram

```mermaid
sequenceDiagram
    participant C as dg-skills pw --ext
    participant W as extension worker
    participant A as approval popup
    participant B as banner in agent tab
    C->>W: snapshot on a new origin
    W->>A: Let the agent use this site?
    A-->>W: Allow
    W-->>C: snapshot
    B->>W: Stop (trusted click)
    W->>W: stop session, drop grants and sites, forget tabs
    C->>W: next verb
    W-->>C: error: the person clicked Stop
```

## Other options

- **A settings page with a standing allowlist.** More UI, and a standing list
  outlives the task that needed it.
- **A banner in the page MAIN world.** Page scripts could read and press it.
- **Stop that only cancels the current verb.** The agent would retry at once;
  the person asked for the session to end.

## References

- `pkg/extension/lib/features/pw-ext-banner.ts`
- `pkg/extension/lib/background/session-control.ts`
- `pkg/extension/lib/background/pw-ext.ts`
- `pkg/extension/lib/background/dialog-shim.ts`
- `pkg/extension/lib/background/daemon-link.ts`
- [ADR 0035](0035-pw-ext-real-browser.md), [ADR 0044](0044-pw-ext-dialogs.md)

## Amended 2026-11-13: Stop in the toolbar popup

A page's own modal `<dialog>` makes the banner inert, so Stop on the page cannot
be clicked. The toolbar popup now lists each session that drives agent tabs,
with its tab count and a Stop button. The popup sends a typed message
(`MSG.pwExtStop`). The worker accepts it only from this extension's own
`popup.html`, by sender id and URL, and only for a session that holds an agent
tab group. It then runs the same `stop` as the banner. The popup shows the
session as stopped after.

- `pkg/extension/lib/features/popup.ts`
- `pkg/extension/lib/background/popup-sender.ts`

## Amended 2026-11-13: one Allow per registrable domain

A sign-in moves between hosts of one company, for example `login.live.com`,
`account.live.com` and `outlook.live.com`. With one entry per origin, the person
clicked Allow for each host. Now the allowlist keys each site by scheme and
registrable domain (eTLD+1) from the Public Suffix List, with its private
section (`siteOf` in `pkg/extension/lib/background/site-key.ts`).

- One Allow covers every host of that domain for the session. A redirect to
  another host of an allowed domain does not ask again. A redirect to a new
  domain asks once on the next verb.
- Private suffixes stay apart: `a.github.io`, `b.github.io`, `*.vercel.app` and
  `*.azurewebsites.net` tenants are separate sites. `outlook.cloud.microsoft`
  and `microsoft.com` are separate sites.
- The scheme stays in the key, so `http` and `https` are separate sites. A
  grouped key also keeps a non-default port (any port other than 80 for
  `http` or 443 for `https`). `example.com` and `www.example.com` share one
  Allow, and `example.com:8080` is its own site, as is `app.example.com:3000`
  (shared with `example.com:3000`). An IP address, `localhost`, a single-label
  host or a bare public suffix has no registrable domain; it keys by its exact
  origin, port included. A host with a trailing dot (`example.com.`) also keys by its exact origin, because the
  list lookup would read it as a bare top-level domain.
- Verbs that ask for one site of one session at the same time share one popup.
  After a Deny, the verbs that were sent before the answer fail without a new
  popup. A verb sent after the answer can ask again.
- The popup title names the domain, with the port when it is not the default
  ("Allow the agent on live.com and its subdomains for this session?") and
  lists the host that asked.
- The worker bundles `tldts` 7.4.19 (pinned, with its `tldts-core` pinned to
  the same version through the root `overrides`). Bump both together, or drop
  the override once `tldts` pins a matching `tldts-core` itself. Only the
  background worker imports it. The options page no longer imports `pw-ext.ts`,
  so the list stays out of the extension pages and out of `pkg/pages`. The worker grows by about 270 KB.
- The mailbox guard, Stop and unmask grants do not change. Stop still drops the
  allowed sites. The "page changed while the site question was open" refusal
  stays, because the mailbox guard ran on the old page.
- Concurrent `dg_` tool calls that ask for one session grant now share one
  popup (`once` in `pkg/extension/lib/background/webmcp-approval.ts`). The grant
  scope stays session, origin, tool and tab group.

**Bad:** an Allow is wider than before. It covers hosts of the domain that the
person did not see, such as other subdomains of a large provider. The private
section of the list limits this for hosting platforms that give each customer a
subdomain.

Two more accepted risks:

- Wildcard DNS services such as `nip.io` group as one site, so one Allow covers
  every address under that domain.
- Concurrent `dg_` calls that share one popup show only the arguments of the
  first call.

- `pkg/extension/lib/background/site-key.ts`
- `pkg/extension/lib/background/pw-ext.ts`
- `pkg/extension/lib/browser-call.ts`
- `pkg/extension/lib/background/webmcp-approval.ts`

## Amended 2026-11-13: Web MCP is apart from pw --ext

[ADR 0046](0046-webmcp-approvals-apart-from-pw-ext.md) separates Web MCP from
browser control. The text above stays as the record of this decision. Where it
says the site allowlist gates every verb, or that Stop drops `dg_` grants, this
amendment replaces it.

- The site allowlist no longer gates `tools` and `call`. Web MCP approvals
  gate `call` instead.
- Stop, on the banner or in the toolbar popup, no longer drops Web MCP grants.
  It still drops unmask grants and allowed sites.
- Web MCP grants are keyed by session, site and tool, with no tab group. The
  toolbar popup revokes them in a Web MCP section apart from Stop.

## Amended 2026-11-13: the banner is a top strip in the DeeGee style

Variant C, "Top strip", was picked in the `/dg:proto` round on 2026-11-13. The
banner is now a full-width strip over the top of the page. It overlays the page
and does not push the page content down. It shows the ghost as an inline SVG,
"DeeGee", "Agent is driving this tab" in uppercase, and the agent tab group
title in a mono font. Stop has the outline style of the popup `.btn-danger`.
A diagonal-stripe band in the accent color sits below the strip. The colors
come from the tokens in `pkg/extension/entrypoints/options/style.css`, with a
`prefers-color-scheme: dark` rule in the shadow root.

The worker reads the group title from the agent record under the agent tab
lock and passes it in the banner call (`bannerTitle` in
`pkg/extension/lib/features/pw-ext-banner.ts`). It removes control and format
characters and keeps at most 40 characters. If the title is empty, the banner
shows the short session id. The banner sets the title as text, never as HTML.
The extension has no web-accessible resources, so the banner loads no image.

The closed shadow root, the trusted-click-only Stop, and the Stop behavior of
the banner and the toolbar popup do not change.

- **Bad:** the strip covers about 50 pixels at the top of the page, so it can
  hide part of a page's own fixed header. The page below the strip still takes
  clicks.

## Amended 2026-11-17: the banner is a pill in the bottom-left corner

A live test on an Outlook agent tab found that the top strip covered Outlook's
fixed top header. The search box was hidden and could not be clicked. The test
on `example.com` passed because that page has no fixed header. This amendment
replaces the placement of the 2026-11-13 top strip amendment and its "Bad" line
about the 50 pixels at the top.

The banner is now a compact pill fixed 12 pixels from the bottom-left corner of
the viewport. It is at most 440 pixels wide, or the viewport width less 24
pixels. The ghost, "Agent is driving this tab", the group title and Stop stay.
The title truncates with an ellipsis, and below 420 pixels of viewport the
title is hidden so Stop stays in view. The "DeeGee" eyebrow is gone to keep the
pill short. The diagonal-stripe band sits on the top edge of the pill.

The banner changes no page style. Stop and `pwExtBanner(false)` remove only the
banner host, so the page layout is the same as before the banner.

A page cannot give up space at the top for an injected strip in a reliable way:

- `html { margin-top }` or `padding-top` moves the normal flow down, but a
  `position: fixed` or `sticky` header stays at the top of the viewport, under
  the strip.
- `html { transform: translateY() }` moves fixed elements with it, but a
  100vh app shell such as Outlook then loses the same height at the bottom.
  It also breaks pages that set their own transform or scroll on `html`.
- `zoom` or a scale has the same 100vh problem and changes the page size.
- A change to page styles must be saved and put back on Stop, and the page can
  change the same styles in the meantime.

- **Good:** the banner does not cover a fixed top header, a sticky toolbar or
  the search box of an app shell.
- **Good:** removal restores the page layout by construction.
- **Bad:** the pill can cover a small area in the bottom-left corner, such as
  the end of a side list or an icon at the bottom of an app rail. The page
  below the rest of the viewport still takes clicks.
- **Bad:** a long group title shows in part. The full title is in the tooltip.

- `pkg/extension/lib/features/pw-ext-banner.ts`
- `pkg/extension/__tests__/pw-ext-banner-e2e.spec.ts`

## Update 2026-11-26

Stop no longer holds until the browser ends. Stop now sends `pw-ext-stop` to the daemon, and the daemon refuses every
later `pw --ext` request of that session. The extension keeps its Stop record until it is older than 24 hours and the
daemon no longer lists the session. See [ADR 0061](0061-dg-plugin-admission-is-signed-and-transport-bound.md) and
`docs/relay-protocol.md`.

## Amended 2026-12-23: closing the last tab

A closed agent tab ends the session's control only when it is the last tab of
the agent's group. Its refusal says the last tab was closed and does not say
the person clicked Stop. The extension does not send `pw-ext-stop` for it, so
the daemon does not refuse the session as a Stop. The agent's own `close` of
its last tab ends nothing: the extension marks that close before it removes the
tab. A group that goes with no tab of it closing, as when its tabs are ungrouped
or moved, ends nothing. An earlier Stop keeps its Stop message. The Stop button
still ends everything at once.
