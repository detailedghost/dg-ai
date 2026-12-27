# The person can allow one listed site in dg's own browser and decides on shared logins

Status: Accepted
Date: 2026-12-26
Topic: Skills

Related: this record builds on [ADR 0078](0078-dg-own-browser-does-not-open-a-site-from-the-phi-list.md), which blocks a listed site in a browser that dg starts, and on [ADR 0077](0077-phi-capture-is-blocked-by-default-and-only-the-person-can-allow-it-in-the-popup.md), which lets only the person allow PHI use from the extension popup.

## Context

- ADR 0078 left one gap by design: in local mode a person could not sign in to a listed site, and a login that a listed site shares with another site through a parent domain was cleared with no way to keep it.
- The decision of the person: one Allow in the extension popup lifts the block and the page hides of ADR 0076 for one list entry in one dg browser. The popup is the shared site popup. No second popup and no second question type exist.
- The shared login is the person's decision too. By default dg does not reuse it.

## Decision

- Only `goto` and `tab-new` ask, for an address that a list entry covers. The pw daemon asks outside its verb queue through one wire verb, `dg-site`, with the members `url` (the entry), `session` (the dg browser session), `id` (a one-time id), `instance` (the launch count of the browser) and `mode` (`ask`, `login` or `alive`; `login` also carries `site`). The verb has no member that carries an answer, a scope, a duration or a PHI choice.
- Only a click in the popup window counts. The popup shows No and Allow, with No selected. It hides the PHI card, the scope, the 30 days and the reason box, and says that every agent that uses the browser can read the site, that a sign-in that the site shares with its parent domain works on that site only, and that Allow closes the tabs of every agent in that browser.
- The extension keeps the real browser and this browser apart. `requestDgBrowser` reads and writes no allowed site, grant, `admit`, `keep` or PHI mark. A `phi` answer from the page is read as No. The extension refuses an entry that the dg daemon did not send in `phiSites`.
- The allowance lives in the memory of the pw daemon (`createAllowFlow` in `pkg/skills-cli/src/pw/core/phi-allow.ts`). It is not in the session record. The answer repeats the one-time id, the entry and the browser session (`dgSiteAnswer` in `@dg/common`), and `askExtension` drops any other text. `apply` also needs a launch count that still matches. An allowed entry that the list no longer holds loses its allowance.
- Several dg browsers that ask about one entry at once share one popup. It names the first browser session and the asking agent. An Allow counts only for that browser session; the others get a fixed refusal with no hold.
- Allow relaunches the browser through `openSession` with `withAllowances`, a list that leaves the allowed entries out. The flag, the proxy skips, the probe, the guard, the route and the page hides read that list. `PhiList.all` stays the whole list and keeps cookies, state files, traces, `tracing-start` and `run-code` closed. An allowance shows pages to agents and never shows a login value.
- A No, a closed popup or a timeout holds the entry for 10 minutes in the extension (`storage.local`, keyed by question kind and entry only; the shared login question has its own hold). No agent session id or browser session name resets it. Stop does not clear it.
- Stop ends the allowance. The extension keeps a list of the sessions that hold access in dg's browser (`dg-browser-use.ts`, `storage.session`), shows each one in the popup with a Stop button, and removes it on Stop, Revoke all, Unpair and Turn off. The pw daemon sends `dg-site` with `mode: "alive"` for the asking agent session before a verb, after a verb and before its reply, before it applies an Allow, and on a 5 second timer outside the verb queue. The dg daemon refuses a stopped session before it relays, and the extension answers an error for a session that is not on its list. Any error, timeout or lost connection ends the allowance, closes the browser and opens it again with the full block at once, also while a verb runs. A verb whose access ended while it ran gets no page data. The bound is 5 seconds plus the round trip after a Stop, and 5 + 8 + 5 seconds (timer, alive timeout, reply grace) after a lost daemon or extension.
- A change of `config.toml` (nanosecond mtime, size or inode) ends every allowance and login approval and relaunches with the full block, so an entry that leaves and returns between two polls is covered. After a crash of the pw daemon the allowance is gone and dg asks again.
- At most one question is open for one asking session and three in total. The rest get the busy refusal with no hold.
- Shared logins: `clearSharedLogins` in `pkg/skills-cli/src/pw/core/cookies.ts` is the single place. It copies each cookie that it clears into `createSharedLogins` (memory only) and skips an entry that the person approved. A `goto` or `tab-new` that reaches a host that a held cookie domain covers asks `login` mode, in the same popup, default No. Yes puts back a host-only, session-only copy for the host that the popup named, only when the cookie is HttpOnly and no other listed entry shares it. The parent-domain cookie stays cleared, a sister host is asked on its own, and the guard replaces a cookie that the site sets again. The copy is hidden from cookie, state and network reads and ends with the approval, with the launch that the Yes was given for, and with the browser. An Allow that relaunches the browser ends every login Yes, so dg asks again. No, a timeout or no extension drops the copy.
- A sign-in on the allowed entry itself is kept for the host of that entry only, in the same way and with no second question. A sign-in flow that needs the parent-domain cookie on another host does not work.
- `network` follows the whole list: it leaves out `cookie`, `cookie2`, `authorization` and `proxy-authorization` and refuses `--request-body` while the list is not empty, also for an allowed entry. It prints no response header or body.
- "Always allow" can be turned on only by ticking its box on a Yes in that popup. It is stored as a nonce and an HMAC with the signer of the 30-day grants, and the nonce is in its own IndexedDB store. An unsigned, damaged or replayed value reads as off. The options page asks the background, shows the state and turns it off, never on. Turning it off, and Revoke all, remove the nonce and end the sessions that got a login through it.

## Consequences

- The relaunch loses the open tabs of every agent in that browser session. The popup says so.
- A program that starts the pw daemon with another `DG_HOME` can answer Allow from a false daemon. This is the same limit as the list file: a program with the person's file rights.
- The agent identity is the client's claim. A same-user program can name another agent in the popup. It still cannot click.
- L5, a limit that dg cannot remove: a page that shows its own request headers or cookie in its body gives the login value to any agent that reads that page. This holds for the site that was asked about, because the browser sends the login there. "Reaches no agent read" means no dg verb returns it; a page that echoes it is outside what dg sees. The default No and the person's decision are the control.
- dg writes the login to no file of its own. The browser profile database holds the cookies that sites set for their own host, encrypted by the browser. The put-back copy is a session cookie, which the browser does not write to that database, and the next start of the browser does not restore session cookies. The e2e test checks the database after the flush window and after a kill.
- A restored shared login is in the browser for the host that the person approved. Its value reaches no verb, trace or file of dg.
- A sign-in flow that needs a parent-domain cookie on a second host does not work, because the copy is host-only.
- A Stop ends access after at most the bound above. A verb that already ran its page read before the check cannot be recalled, but its reply is dropped.
- The Windows browser of `open --windows` is not asked about, because dg did not start it in a way that it can relaunch. It stays blocked.
- Not proven: Chrome and Edge, headed browsers, macOS and Windows.

## Diagram

```mermaid
flowchart TD
  A[goto or tab-new to a listed address] --> B[pw daemon: dg-site ask, one-time id]
  B --> C[dg daemon relay: refuses a stopped session and a peer without the verb]
  C --> D{hold for this entry?}
  D -- yes, 10 minutes --> X[blocked]
  D -- no --> E[one popup per entry: No or Allow]
  E -- No, closed, timeout --> X
  E -- Allow --> F{answer repeats id, entry, session, launch?}
  F -- no --> X
  F -- yes --> G[relaunch without the entry; the other entries keep the block]
  G --> H[alive check keeps it while the asking session runs and the entry stays listed]
  H -- Stop, error, entry leaves the list --> X
```

## Other options

- Write the allowance to the session record. A restart or a copy of the record could then keep it, so the pw daemon keeps it in memory only.
- Let the page or the agent send the answer. Only a click in the popup counts, so the verb has no member for it.
- Ask for each browser session in its own popup. Several popups for one entry give a page or an agent a way to flood the person, so one popup per entry joins them.
