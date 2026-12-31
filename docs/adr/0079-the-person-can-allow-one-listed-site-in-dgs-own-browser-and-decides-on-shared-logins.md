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
- Only a click in the popup window counts. The popup shows No and Allow, with No selected. It hides the PHI card, the scope, the 30 days and the reason box, and says that every agent that uses the browser can read the site, that a sign-in that the site shares with its parent domain works on that site only, that sister sites stay closed until the access ends, and that Allow closes the tabs of every agent in that browser.
- The extension keeps the real browser and this browser apart. `requestDgBrowser` reads and writes no allowed site, grant, `admit`, `keep` or PHI mark. A `phi` answer from the page is read as No. The extension refuses an entry that the dg daemon did not send in `phiSites`.
- The allowance lives in the memory of the pw daemon (`createAllowFlow` in `pkg/skills-cli/src/pw/core/phi-allow.ts`). It is not in the session record. The answer repeats the one-time id, the entry and the browser session (`dgSiteAnswer` in `@dg/common`), and `askExtension` drops any other text. `apply` also needs a launch count that still matches. An allowed entry that the list no longer holds loses its allowance.
- Each approval has one owner and one full key: asking session, kind, entry and host. A Stop ends the approvals of its session only. The put-back cookie goes with the last owner of its entry and host. A session with no Yes of its own cannot `goto` a host that uses the login of another session. The daemon checks this again when the turn of the command comes, because another session can get its login while the command waits. An allowance has one owner, and its end ends it for every session in that browser.
- While an entry is allowed, every other host below the widest parent domain through which it can share a cookie is closed in that browser, until the person says Yes to the shared login question for that host. The rule comes from the person: do not reuse by default, ask. `sharedParent` lets the browser itself decide the parent domain in an empty throwaway context, so its public suffix list applies. The block is a `MAP` rule for the parent domain with `EXCLUDE` rules for the open hosts (never for a host that another listed entry blocks), the proxy skips, the probe, the fresh cache, the guard, the fall-through of agent routes, and the removal of the service worker stores at the start. The last two exist because an agent route or an old service worker answers with no network and runs a page on the sister origin before the guard cuts it. A Yes relaunches the browser, because the flag is fixed at the start, and ends each other login Yes. A No is kept until the allowance ends.
- Several dg browsers that ask about one entry at once share one popup. It names the first browser session and the asking agent. An Allow counts only for that browser session; the others get a fixed refusal with no hold.
- Allow relaunches the browser through `openSession` with `withAllowances`, a list that leaves the allowed entries out. The flag, the proxy skips, the probe, the guard, the route and the page hides read that list. `PhiList.all` stays the whole list and keeps cookies, state files, traces, `tracing-start` and `run-code` closed. An allowance shows pages to agents, and no verb returns a login value from the cookie store. The pages of the browser itself follow the whole list too: they stay closed, and the new tab page stays hidden, while an entry is allowed.
- A No, a closed popup or a timeout holds the entry for 10 minutes in the extension (`storage.local`, keyed by question kind and entry only; the shared login question has its own hold). No agent session id or browser session name resets it. Stop does not clear it.
- Stop ends the allowance. The extension keeps a list of the sessions that hold access in dg's browser (`dg-browser-use.ts`, `storage.session`), shows each one in the popup with a Stop button, and removes it on Stop, Revoke all, Unpair and Turn off. The pw daemon sends `dg-site` with `mode: "alive"` for the asking agent session before a verb, after a verb and before its reply, before it applies an Allow, and on a 5 second timer outside the verb queue. The dg daemon refuses a stopped session before it relays, and the extension answers an error for a session that is not on its list. Any error, timeout or lost connection ends the allowance, closes the browser and opens it again with the full block at once, also while a verb runs. A verb whose access ended while it ran gets no page data, the files that it wrote are deleted (`trackWrites`, `dropDownloads`), and a file that it replaced gets its old content back. The same holds for a verb whose reply is dropped because the list changed. The bound is 5 seconds plus the round trip after a Stop, and 5 + 8 + 5 seconds (timer, alive timeout, reply grace) after a lost daemon or extension.
- A removal wins. The extension keeps the time of each Stop, Revoke all, Unpair and Turn off. For 20 seconds, longer than the bound above, it refuses `alive`, a record and a new question for that session, and it never records an answer to a question that opened before the removal. Revoke all answers each open dg browser question with No.
- A session that sends no `alive` for 30 seconds leaves the popup list, so a closed or killed browser does not stay there.
- At each start with a kept profile and a list that is not empty, `purgeSessionCookies` removes every session cookie before the probe and before any page.
- A change of `config.toml` (nanosecond mtime, size or inode) ends every allowance and login approval and relaunches with the full block, so an entry that leaves and returns between two polls is covered. After a crash of the pw daemon the allowance is gone and dg asks again.
- An answer counts only for the `config.toml` that the question was asked for. A change before, during or right after the relaunch refuses the command. After the relaunch, the daemon asks `alive` once more before the command runs. Each failed `alive` check ends all access of that agent session, also the check before an answer.
- An Allow counts only for the request that the popup showed, or for an exact copy of it: the same id, kind, agent, sessions, entry and login host.
- One object per browser owns the shared logins. An approval starts and ends at once. Each read and write of browser cookies takes its turn, and each copy is either written or doomed. A command starts only when no doomed copy is left, and dg looks once more right before the command runs. A cookie call that does not end in 10 seconds fails the turn: dg gives that browser no more turns, closes it and opens it again. A call that ends later changes nothing in the new browser. A login that ends during its own write is deleted in the same turn.
- When the old browser does not close, or a new one fails its start and does not close, the daemon runs no more commands in it, tries to close it again, and keeps its registry record if that fails too.
- A dropped verb deletes each download that began after the verb started, in any tab, because a verb can start a download in each tab. A download that began before the verb is not its download, so it stays unless its own source is on the list.
- At most one question is open for one asking session and three in total. The rest get the busy refusal with no hold. Each question starts the wait of the caller again, so two questions in a row do not end the command. When the caller is gone, the daemon does not use its approvals.
- Shared logins: `clearSharedLogins` in `pkg/skills-cli/src/pw/core/cookies.ts` is the single place. It copies each cookie that it clears into `createSharedLogins` (memory only) and skips an entry that the person approved. A `goto` or `tab-new` that reaches a host that a held cookie domain covers asks `login` mode, in the same popup, default No. Yes puts back a host-only, session-only copy for the host that the popup named, only when the cookie is HttpOnly and no other listed entry shares it, also when the person said Yes for that entry too. An entry for the cookie's own domain or a parent of it counts as sharing it, also when it joined the list later. A Yes writes only for its own host. It never replaces a cookie that the host set itself, and a copy that the host changed or deleted does not come back there with a later Yes, until the site sets a new shared login. The copy goes at the time when the first cookie would end. The parent-domain cookie stays cleared, a sister host is asked on its own, and the guard replaces a cookie that the site sets again. The copy is hidden from cookie, state and network reads and ends with the approval, with the launch that the Yes was given for, and with the browser. An Allow that relaunches the browser ends every login Yes, so dg asks again. No, a timeout or no extension drops the copy.
- A shared login that a kept profile stored before the start is deleted before the launch (`forgetSharedLogins`, ADR 0078), because a restored tab could send it before the guard runs. Its value is encrypted in the profile, so dg cannot hold a copy and does not ask about it: the person signs in again. A shared login that a saved state (`open --from`) carries never enters the browser. It goes to memory, and a Yes can put it back. The file is read once. A relaunch of that browser starts with what the browser held before, without the listed sites, and keeps it in memory only.
- A sign-in on the allowed entry itself is kept for the host of that entry only, in the same way and with no second question. A sign-in flow that needs the parent-domain cookie on another host does not work.
- `network` follows the whole list: it shows the value of a request header only for the names in `SHOWN_HEADERS`, shows each other header as hidden, and refuses `--request-body` while the list is not empty, also for an allowed entry. It prints no response header or body.
- "Always allow" can be turned on only by ticking its box on a Yes in that popup. It is stored as a nonce and an HMAC with the signer of the 30-day grants, and the nonce is in its own IndexedDB store. An unsigned, damaged or replayed value reads as off. The options page asks the background, shows the state and turns it off, never on. Turning it off, and Revoke all, remove the nonce and end the sessions that got a login through it. A login that Always gave before Turn off, and that is recorded after it, does not count. A removal only writes its time, and no record is deleted. An access counts while its question is newer than each removal that applies to it, so a late or waiting answer cannot bring it back. Turn off keeps each of its times, and only the first one after an automatic answer ends it, so a later Turn off does not refuse a manual answer.

## Consequences

- The relaunch loses the open tabs of every agent in that browser session. The popup says so.
- A program that starts the pw daemon with another `DG_HOME` can answer Allow from a false daemon. This is the same limit as the list file: a program with the person's file rights.
- The agent identity is the client's claim. A same-user program can name another agent in the popup. It still cannot click.
- L5, a limit that dg cannot remove: a page that shows its own request headers or cookie in its body gives the login value to any agent that reads that page. This holds for the site that was asked about, because the browser sends the login there. "Reaches no agent read" means no dg verb returns it; a page that echoes it is outside what dg sees. The default No and the person's decision are the control.
- dg writes the login to no file of its own. Full Chromium writes session cookies, the put-back copy too, to the database of a kept profile up to 30 seconds later, and restores them after a hard kill; the headless shell does not. An earlier text of this record said that they are never written, which is wrong. dg found no Chromium switch that stops the write, so the row is on disk from the flush to the flush after the end of the approval, and after a hard kill until the next dg start of that profile. A program with the person's file rights can read it; Playwright starts Chromium with `--password-store=basic` (Linux) and `--use-mock-keychain` (macOS), so the key is fixed and public. The purge at the start also removes the session cookies of other sites.
- A restored shared login is in the browser for the host that the person approved. No cookie, state or network verb, no trace and no file of dg shows its value.
- Agents do not get a login value from dg, but a script on an allowed or approved page, `eval` included, can read a cookie without HttpOnly. For a parent-domain cookie this lasts for up to one second each time the site sets it, until dg clears it. dg never puts such a cookie back.
- The page address in a reply, `tab-list`, `network` and a link address in a snapshot can hold a token that the site put in the address.
- A sign-in flow that needs a parent-domain cookie on a second host does not work, because the copy is host-only.
- A page part or a sign-in step on a sister host fails while an entry is allowed and the person gave no Yes for it. A Yes for a sister host loses the open tabs and the session cookies of the allowed site.
- With a proxy from the environment, the allowed site and its sister hosts are reached without the proxy, because a proxy would skip the name block.
- While no entry is allowed, sister sites are open, so an unlisted site that sets a parent-domain cookie shares it with an open sister page for up to one second. The window starts again each time the site sets the cookie.
- Two agents in one browser share its pages. A Stop of one of them removes a login only when no other one has its own Yes for that host.
- A hard kill leaves the staging folder of a running video, and the old-content copy of a file that a verb was replacing, on disk.
- A Stop ends access after at most the bound above. A verb that already ran its page read before the check cannot be recalled, but its reply is dropped.
- The Windows browser of `open --windows` is not asked about, because dg did not start it in a way that it can relaunch. It stays blocked.
- `phi-dg-browser-chain.spec.ts` proves the chain with the real extension build, a temporary dg daemon and real clicks in a private network namespace.
- Not proven: Chrome and Edge, headed browsers, macOS and Windows, HTTPS sites and partitioned cookies.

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
- Make the clear faster. The window gets smaller and a page that loops still reads the cookie, so sister hosts are closed instead.
- Ask for each browser session in its own popup. Several popups for one entry give a page or an agent a way to flood the person, so one popup per entry joins them.
