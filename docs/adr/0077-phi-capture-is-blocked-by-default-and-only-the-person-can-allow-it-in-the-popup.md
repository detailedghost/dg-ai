# PHI capture is blocked by default and only the person can allow it in the popup

Status: Accepted
Date: 2026-12-25
Topic: Skills

Related: builds on [ADR 0076](0076-pw-refuses-lookups-by-text-or-value-on-a-phi-site-in-ext-and-local-mode.md), which left `dg proto --ext` and the demo recorder unchanged and said a later allowance goes into the one PHI decision.

## Context

- A PHI site gives the agent no page data. Two kinds of path still copied the page: `dg proto --ext` (a style scrape, a planted prototype and a preview picture) and the recorders of `/dg:demo` (tab capture in the extension, and a Playwright video in local mode).
- The person said the block must not be absolute: the data is sometimes dummy data, or changes fast. So the person needs a way to allow it. An agent must never be able to give that okay.
- Local mode has no popup, so no person-only channel exists there.

## Decision

- Capture is refused on a PHI site by default. In the extension, `dg proto --ext` refuses before a tab opens, again when the tab lands, on each report from the page, and around the preview picture. The tour recorder refuses at the record gesture (shortcut and popup button), drops the whole take when its tab moves to a PHI site, a site becomes PHI or an allowance ends, and checks again at save. A dropped take keeps no frame, because the offscreen buffer is cleared and nothing is written.
- The person can allow one exact origin in the extension popup, with two choices: "Recording and prototypes only" and "Everything". Both leave the site marked as PHI. The first opens the capture paths only. Agents still cannot read the page, its titles or its values, and their refusal says so. The second makes the pw decision answer as for a site that is not PHI.
- `phiRefusal` in `pw-ext.ts` stays the one place that decides for a read, a hidden page or a lookup. It asks the allowance store for the exact origin of the address it was given, so each frame is decided by its own origin. Capture paths ask `captureRefusal` or `tabRefusal` of the same gate, which also knows the session flags, the grants and the list of `pw.phi_sites` that the daemon sent. `captureRefusal` and the allowance store judge a `blob:`, `filesystem:` or `view-source:` page by its inner address, as `phiRefusal` does.
- Only the popup page can give it. The registrar takes `dg-phi-allowance:set` only from the sender `popup.html` of this extension, with no tab and no frame. A test lists the senders it refuses, and a source test lists the files that may call the writer. The popup sends the origin it showed with the choice. The registrar refuses a capture or everything choice when the tab shows another origin now, answers with the new view and a reason, and the popup says why and shows no choices for the new site: when the tab changes origin while the popup is open, it says "The tab changed. Open the popup again." Off applies to the origin that was shown, also when the tab is gone. It applies in the moment it arrives, so a slow Off cannot remove a newer choice. The other popup actions take no tab: Stop, Revoke, Revoke all, Close group and the PHI box of the site question name their own session, grant or request, and only tighten. Hand a tab over adds no site allow, so the site question still runs on that tab.
- The allowance lives in `storage.session` only: memory, never disk, cleared by a browser restart or an extension reload. It is also cleared by Stop, Revoke, Revoke all, the end of any session and the loss of the last tab of an agent group. This is earlier than the person's choice and is on purpose: it is reliable and the popup line says so. A failed read means no allowance. Each choice takes a number when it arrives, and a later choice or any clear makes it stale, so a choice that is still being saved does not outlive the end. An allowance wins over `pw.phi_sites`, for this browser only.
- When the allowance ends or narrows, the capture gate answers at once and tells its listeners; a running take and a waiting prototype request are dropped. This holds for each origin that the take or the request showed, also when the tab left it or its frame is gone. The recorder keeps these origins in `storage.session`, so a new service worker still knows them. The end of a take and each result of a request wait for the page load checks that still run. The recorder asks the background before it writes a take to IndexedDB, and no answer is a refusal. The request and the save report name the take, and a report of another take removes only the stored video of its own take. A check of a running take that fails drops the take. A pw reply that began under it is dropped by the existing check after the action. A small note in the page and the popup say which allowance is on, and one line says when it ends.
- A mark that the person set in the site question is also kept as a capture mark in `storage.session`, one per site. Ending a session, closing a group, releasing a flag, Revoke and Revoke all do not remove it, so an agent cannot clear it by ending its session. Remembered 30-day grants of any group that carry the PHI flag count too. Only a browser restart or an extension reload ends it. A failed Allow removes the session flag it set and keeps the capture mark, because the person ticked the box. The person has no control that removes it; the "Everything" allowance lifts it for one site. The same mark refuses pw reads, titles, addresses, lookups and element names in every session until the browser restarts: `phiMark` asks `siteMarked`, so a plain Allow, an older grant or a grant for all sessions does not open the site. "Everything" lifts it for that site; "Recording and prototypes only" keeps reads refused. The refusal text says the mark holds in every session, and the site question leaves out the plain Allow card on a marked site and points to the popup. A wrong PHI click therefore holds until the browser restarts, and an allowance ends when any session ends.
- A failed clear of the allowances on Stop is logged. On Revoke the grant is removed even when the clear fails, and the popup gets the error.
- A host with a final dot is the same site as the host without it in every PHI decision, also for a flag that an older version stored with the dot: the allowance origin, the capture mark, the flags, the daemon list and `isPhiSite`.
- Agents can see that a site is PHI and which allowance is on, in the refusal text and in the `### Page` block, so they do not try in vain. This tells an agent that the person judged the site and was at the browser. It does not tell the agent what the page holds.
- The daemon sends the list of `pw.phi_sites` to the extension in a `phi-sites` frame (`sites` and `readable`). Both daemons send it after the session list of each connect from the extension, including the first connect of a fresh home, and again after an extension keepalive when the list differs from the last one sent on that socket. Neither daemon watches the file, so a change reaches the extension within one keepalive interval of 20 seconds. Pages, CLI sockets and peers of another origin get no frame.
- The extension takes the listed sites from that frame only, and keeps the sites in `storage.session`. It only adds: a later frame never removes a site until the browser restarts, and an empty or unreadable list removes none. Frames are applied one after the other in the order they arrive. A list counts from the moment it arrives, before the storage holds it. It tells the listeners in that moment too. The worker keeps every list that it got in memory, so a failed write loses none. The old stored list is removed before the new one is written, so after a failed write a new worker has no list and refuses every capture. When the old list cannot be read, it is removed too, and captures are refused until the next list arrives. `phiRefusal` also uses the stored sites, together with the `phiSites` of the request. A pw request no longer writes it. The gate answers in this order: a mark of the person (a session flag, a group flag, a capture mark or a PHI grant) gives the PHI text unless the exact origin has an allowance; an allowance for the exact origin lets the capture through; no list yet gives a text that says the daemon has not sent the list; a listed site gives the PHI text, even when the last list was not readable; a list that was not readable and does not name the site gives a text that says the daemon could not read `config.toml`. The two texts never call a page a PHI site.
- With no daemon connected the stored list still serves, so a daemon restart during a take does not cut it. A fresh browser has no list, because `storage.session` ends with the browser. Then every capture is refused until a daemon connects with a dg session. A link with no session carries no list, and the refusal text tells the person to start a session. The person can use the extension alone for everything but capture.
- `dg proto --ext` has no check of its own. The CLI request has no `phiSites` field, and a fixture pins that in both validators. The extension ignores any word in a request about which sites are PHI.
- The gate also judges every frame of the tab, visible or not, when a take or a prototype starts, when a frame commits while it runs, around the preview picture and at save. An allowance for the page does not cover a PHI frame of another origin. Frames that cannot be listed refuse the capture.
- A tab whose page is blank or has no site of its own (`about:`, `data:`, a `blob:` with no origin) refuses the capture, because a PHI page can have opened and filled it. A frame of that kind counts by the pages around it. A local file is not such a page.
- An end of an allowance counts for each take, request and pw reply that began before it, also when the person gives a new allowance right after. The next one may use the new allowance. A moment without a readable list counts in the same way: a take or request that ran through it is dropped on each site with no allowance, also when the next list is readable. A change from "Everything" to "Recording and prototypes only" ends reads in the same way.
- The offscreen recorder asks the background right before it starts to capture, with the same question as before the write. It waits for the answer, and no answer is a refusal. The time limit for the overlay does not count here.
- The preview picture is taken of the tab in front of the window. The background asks for that tab again right before the picture, and drops the picture when another tab came to the front in between.
- `storage.session` is pinned to trusted contexts at start, so no content script reads or writes the allowances or the list.
- A reply that is dropped because the page turned PHI says so: the person flagged the site, the tab moved to a PHI site, or an allowance ended. The constant is `PHI_CHANGED_DURING`; ADR 0075 names it `PHI_FLAGGED_DURING`.
- Local mode gets no allowance. `dg demo` refuses a plan that touches a site in `pw.phi_sites`, refuses when `config.toml` cannot be read, and drops a run that reaches one. The player process reads the list itself and takes none from its job. It watches each frame load in each page of the recorded context, so a short visit, a frame or a new page on a listed site stops the drive and drops the run. It watches the setup that is not recorded too, and takes no sign-in state from a setup that reached a listed site, also when it reaches one while it closes.

## Consequences

- A person who wants a prototype or a recording of a PHI page does one click in the popup. Nothing an agent can send gives the okay, and the okay goes to the site that the person saw.
- The allowance reaches a site from `pw.phi_sites` for `dg proto --ext` and for the recorder, because the extension has the list from the daemon.
- Capture needs a daemon and a dg session that have connected since the browser started. After a browser restart with no daemon, recording and prototypes are refused.
- A change to `pw.phi_sites` reaches the extension on its next keepalive, within 20 seconds. A site added in that gap can be recorded. A running take is dropped when the new list arrives.
- A `config.toml` that cannot be read refuses every capture, and drops a running take.
- The popup lists an allowance only for a site the extension knows as PHI, or one that already has an allowance. It shows nothing before the list has arrived.
- A page with a hidden PHI frame is refused too. The top frame of the frame list is judged as well as the address of the tab.
- The recorder and `dg proto --ext` judge the address of the navigation event first, and read the tab only after it. A take is checked again when its capture goes live. Each take has an id, and an abort that reaches the offscreen document before the start message keeps that take from starting. A take starts with the origins that the tab showed at the record gesture, and its tab is checked again right before the capture. A second start is refused while a take is prepared, recorded or written. The recorder has one slot, so an abort drops the take that runs, whatever id it names; an abort that comes after a normal stop but before the write ends removes the stored take and reports it as not saved. The background remembers the id of the take it aborted, so a save report for that id is refused even when the tab has left the PHI page. The service worker keeps that id in memory only, so a restart in the gap loses it.
- A site that the person removes from `config.toml` stays PHI in the extension until the browser restarts or the extension reloads, and its refusal text still names `config.toml`.
- A browser restart or an extension reload clears the capture mark. `dg proto --ext` asks no site question, so afterward only `pw.phi_sites` or a flag that the site question set again marks the site for it.
- Trust this daemon names the daemon the popup showed, and the extension pins nothing when another daemon is live at the click.
- A browser without the `webNavigation` permission (Firefox) cannot list frames, so it refuses prototypes.
- A proto request is not gated by an extension that predates this change. The relay has no minimum extension version for proto.
- Not covered: `state-save`, local `tracing-*` and `video-*`, and `dg verify` screenshots.
- The on-page note shows in a recording.

## Diagram

```mermaid
flowchart LR
  A[capture path or pw read] --> B{PHI site?}
  B -- no --> R[run as before]
  B -- yes --> C{allowance for this exact origin?}
  C -- none --> X[refuse, ask the person to use the popup]
  C -- recording and prototypes only --> D[capture paths run, reads stay refused]
  C -- everything --> E[acts like a site that is not PHI]
  P[popup page only] --> S[(storage.session)]
  S --> C
```

## Other options

- A CLI verb, a config key or a daemon frame to give the okay. An agent can send each of them, so it is not the person's okay.
- Keep the allowance in `storage.local` so it survives a reload. It would reach disk and outlive the person's intent.
- One allowance for pw reads, capture and lookups. The person picks each time, so the decision splits by question.
- An allowance in local mode through a flag or an environment variable. The agent sets both. Local mode stays without one.
- A file watcher in each daemon to send the list the moment it changes. It costs native size and memory for a gap of 20 seconds.
- Send the list inside each pw request only. A prototype or a recording starts with no pw request, so the gap stays.
- Refuse capture whenever no daemon is connected, even with a stored list. A daemon restart would cut a running take for no gain.
- Keep the list in `storage.local`. It would outlive the browser and serve a list that may be old.
