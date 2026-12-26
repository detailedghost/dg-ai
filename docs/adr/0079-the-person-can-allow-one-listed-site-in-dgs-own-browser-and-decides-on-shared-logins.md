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
- Only a click in the popup window counts. The popup shows No and Allow, with No selected. It hides the PHI card, the scope, the 30 days and the reason box, and says that every agent that uses the browser can read the site, that a sign-in stays in the profile, and that Allow closes the tabs of every agent in that browser.
- The extension keeps the real browser and this browser apart. `requestDgBrowser` reads and writes no allowed site, grant, `admit`, `keep` or PHI mark. A `phi` answer from the page is read as No. The extension refuses an entry that the dg daemon did not send in `phiSites`.
- The allowance lives in the memory of the pw daemon (`createAllowFlow` in `pkg/skills-cli/src/pw/core/phi-allow.ts`). It is not in the session record. The answer repeats the one-time id, the entry and the browser session (`dgSiteAnswer` in `@dg/common`), and `askExtension` drops any other text. `apply` also needs a launch count that still matches. An allowed entry that the list no longer holds loses its allowance.
- Several dg browsers that ask about one entry at once share one popup. It names the first browser session and the asking agent. An Allow counts only for that browser session; the others get a fixed refusal with no hold.
- Allow relaunches the browser through `openSession` with `withAllowances`, a list that leaves the allowed entries out. The flag, the proxy skips, the probe, the guard, the route and the page hides read that list. `PhiList.all` stays the whole list and keeps cookies, state files, traces, `tracing-start` and `run-code` closed. An allowance shows pages to agents and never shows a login value.
- A No, a closed popup or a timeout holds the entry for 10 minutes in the extension (`storage.local`, keyed by question kind and entry only; the shared login question has its own hold). No agent session id or browser session name resets it. Stop does not clear it.
- Stop ends the allowance. The pw daemon sends `dg-site` with `mode: "alive"` for the asking agent session before a verb when the last answer is older than 5 seconds and on a 5 second timer. The dg daemon refuses a stopped session before it relays. Any error, timeout or lost connection ends the allowance and relaunches with the full block.
- Shared logins: `clearSharedLogins` in `pkg/skills-cli/src/pw/core/cookies.ts` is the single place. It copies each cookie that it clears into `createSharedLogins` (memory only) and skips an entry that the person approved. A `goto` or `tab-new` that reaches a host that a held cookie domain covers asks `login` mode, in the same popup, default No. Yes puts back only the cookies that no other listed entry shares. No, a timeout or no extension drops the copy. "Always allow" can be turned on only by ticking its box on a Yes in that popup. The options page shows it and turns it off, never on.

## Consequences

- The relaunch loses the open tabs of every agent in that browser session. The popup says so.
- A program that starts the pw daemon with another `DG_HOME` can answer Allow from a false daemon. This is the same limit as the list file: a program with the person's file rights.
- The agent identity is the client's claim. A same-user program can name another agent in the popup. It still cannot click.
- A removal and a return of an entry inside the one second poll of the list can go unseen, so the allowance would stay.
- A sign-in stays in the profile when an allowance ends. ADR 0078 keeps it inert on the next launch.
- A restored shared login is in the browser, so an unlisted sibling site that the person approved can use it. The person approved that in the popup. Its value still reaches no agent read, trace or file.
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
