# pw uses Blood Browser first for a headless scratch open and falls back to Chromium one time

Status: Accepted
Date: 2026-12-26
Topic: Skills

Related: [ADR 0078](0078-dg-own-browser-does-not-open-a-site-from-the-phi-list.md). Blood Browser is a browser that dg cannot block by name, so it stays outside the guard of that record.

## Context

- Blood Browser is a small headless browser that a person can install. A headless `--scratch` open keeps no login, so it is the one kind of open where a pre-alpha browser costs little.
- Version 0.1.1 fails in known ways: a cold font cache, a very large page, a 403 answer, and a missing trusted-roots file on a system that is not Debian-like. A person who opens a page wants the page, so a failure must not end the open when Chromium can do the job.
- Chromium must not repeat an action of the caller. dg cannot know if a click reached the site before a failure, so it switches only while the session ran verbs that read.
- The person decided on 2026-12-26: only a headless open that keeps no login uses Blood Browser first, and each address is allowed with the TLS risk accepted.

## Decision

- dg uses Blood Browser first only for a local, headless `--scratch` open with no `--browser`, `--from`, `--profile` or `--wsl-headed`, no `DG_BROWSER` or `DG_VERIFY_BROWSER`, `pw.blood` on, an empty `pw.phi_sites` and a program found by `resolveBlood`.
- A session that can hold a saved login never uses it: a persistent profile, `--profile`, `--from`, the Windows browser and `pw attach` keep Chromium. A Blood spec is scratch with no profile and no saved state, and `state-load` never runs in it.
- The person installs Blood Browser. dg never downloads it, and an agent does not run its installer.
- Three ways turn it off: `pw.blood = false`, `DG_PW_BLOOD=0` (it beats the key) and `--browser=chromium` for one open.
- It does not run while the PHI list holds a site or cannot be read, and no approval changes that. `pw open` and the check of the launch spec in the daemon read the list before `resolveBlood`, so the program does not run even for `--version`, and `--browser=blood` exits 1 also when the program is missing. With an empty list, a missing program exits 3. Only `dg doctor pw` runs `--version` with each list, because a person asks it if the program is there, and it opens no page. Each Chromium that dg starts in its place, after a failed start or in a switch, goes through `openSession`, so it starts with the name block of ADR 0078 and its proof, or it does not start. A Blood session that runs when a site joins refuses each verb but `close`.
- A start check runs at each Blood start: one `ariaSnapshot` on the blank page. When it passes, the check passes. With no font cache it fails but builds the cache, and then a second one on a new blank page must pass.
- These failures start a switch for a session that dg picked: a start failure, `state-load`, a `goto` with a `net::ERR_` error or a timeout, `Page memory limit exceeded` or a page script timeout of a verb that names no element, a page crash, and a `goto` whose main document has status 403.
- A switch runs only for a clean session (`CLEAN_VERBS`), carries the address only, and runs one time. The daemon that owns the session does it inside its queue of verbs: it closes Blood Browser, opens Chromium through `openSession` (so with the block proof, the guard and the list watch), writes the browser into its record, loads the address, runs the failed verb one time and answers the caller. The process, the key and the socket stay. A verb outside the list is never run again by dg.
- A verb that waited during the switch runs in Chromium, and dg refuses it when it names an element ref of Blood Browser. A close during the switch closes both browsers and waits at most 5 s for a Chromium that still starts, so it ends inside the time that `pw close` waits. When Chromium does not start, the session ends.
- Blood Browser runs only with an empty PHI list, so a switch completes only with an empty list. The daemon reads the list at one gate before Chromium starts, before each step in Chromium, and after the last browser work, before it replies. When the list is not empty or cannot be read at one of these times, or in any other read since the verb started, dg closes the browser, removes the session and gives one fixed reply. The downloads of Blood Browser stay under the list checks of the Chromium that took its place (`takeOver`), also while that Chromium starts (`listDuringSwitch`), so a site that joins later also deletes them. The reply has no address, page text, result or cause, and it names the files that dg saved while the verb ran.
- One 429 answer of a main document ends the choice to switch for the whole session. dg reads it from the events of the browser, in any tab, and compares no address and clears nothing. A new `pw open` starts fresh. dg reads the limit again after Blood Browser closed, and a 429 answer there ends the session with no Chromium start. The 403 rule needs status 403 in the answer to the `goto` and in the last main document of the page that the `goto` used. A 403 page that opened another tab does not switch, also when that tab closed again, when its snapshot fails, or when the 403 page never ends its load. This holds for that page only: a later `goto` in the tab that it opened can switch, and it loads its own address.
- The verb does not run again when a dialog is open in Chromium directly before it. dg checks this at one place, directly before the handler of the second run.
- A `snapshot` or `screenshot` of an element that times out starts no switch, because the element can be missing.
- dg changes no identity and does not retry: no user agent, no automation mark, no wait. A 429 answer never starts a switch.
- A session opened with `--browser=blood` never switches. The reply is the error of the engine.
- `DG_BROWSER` and `DG_VERIFY_BROWSER` that point at Blood Browser are refused by the name, in capital or small letters, of the path, of a symbolic link on the way or of the file at the end, or because `DG_BLOOD_BROWSER` names the same file, with no program run. A system Chrome or Edge, and the browser that dg downloaded, do not count when they are Blood Browser by the same check.
- `pw attach` and the set verbs (`cookie-set`, the storage set verbs, `fill`, `type`, `eval`) are not changed. A typed password cannot be stopped, so the docs tell agents not to sign in when the open line says `- Browser: blood`.

## Evidence

- Program: Blood Browser 0.1.1, linux-x64, SHA-256 `6cd83be6e387386ed6bb9106ce8cf79604e10cb27baed76771a5b1b610de897b`. Date: 2026-12-26. Base commit: `9adfbd951b4f278914c1b3a7f0d278632e70c277`.
- Real program results of both slices, from `plan.md`:

  Slice 1, 2026-12-26.
  - Program: Blood Browser 0.1.1, linux-x64, SHA-256 6cd83be6e387386ed6bb9106ce8cf79604e10cb27baed76771a5b1b610de897b (matches the pin).
  - Base commit: 9adfbd951b4f278914c1b3a7f0d278632e70c277. It is an ancestor of HEAD and not an ancestor of 3f2651a6b.
  - Chromium of the sandbox: chromium-1259 (the newest chromium-* folder of the Playwright cache).
  - Sandbox: the one-line bwrap command of slice 1, no network, 127.0.0.1 fixture only, run with flock and nice. Spec: pkg/skills-cli/__tests__/pw/e2e/blood-session.spec.ts. Result: 2 pass, 0 fail, 0 skipped.
  - First `open --scratch --headless <url>` on a new empty cache: exit code 0, stdout holds `- Browser: blood` and the page address, the fixture got exactly one request for `/`.
  - Real program: snapshot holds the page text: pass. `pw list` shows `browser: blood` and `profile: <in-memory>`: pass. Open with `--browser=blood` on the same cache after close: pass. After the last close: no `blood-storage.json`, no profile directory, no Playwright profile in TMPDIR, no process of the pinned program: pass. While the session is open, the program process and the Playwright profile exist (so the leftover check can see them).
  - Names that moved against 9c929f8b2: none found; each symbol of the plan exists (`start` and `NO_BLOCK_ENGINE_ERROR` in browser.ts, `earlyRefusal` in dispatch.ts, `UNGUARDED_ERROR` in phi-guard.ts, `TRACE_REFUSED_ERROR` for tracing-start). `OpenDeps.phiSites` already existed and is required, so only `resolveBlood` and `bloodEnabled` are new optional members. The not-guardable flag now reaches dispatch through `VerbGate` (`prepareVerb`), and `blood` is an optional member of the same type.
  - The large-page case ran in slice 2.

  Slice 2, 2026-12-26.
  - Program: Blood Browser 0.1.1, linux-x64, SHA-256 6cd83be6e387386ed6bb9106ce8cf79604e10cb27baed76771a5b1b610de897b (matches the pin).
  - Base commit: 9adfbd951b4f278914c1b3a7f0d278632e70c277.
  - Chromium of the sandbox: chromium-1259 (the newest chromium-* folder of the Playwright cache). It started inside the sandbox with no change to the command.
  - Sandbox: the one-line bwrap command of slice 1, no network, 127.0.0.1 fixture only, run with flock and nice. Spec: pkg/skills-cli/__tests__/pw/e2e/blood-fallback.spec.ts. Result: 6 pass, 0 fail, 0 skipped.
  - /refused with open --scratch --headless: pass. Exit code 0, stdout holds '- Browser: blood', stderr holds the switch notice with 'the site answered 403', exactly two GET requests for /refused (first User-Agent holds blood-browser, second holds HeadlessChrome and not blood-browser), pw list shows browser: chromium, no process of the pinned program is left.
  - User-Agent of that second request equals the User-Agent of the same open with DG_PW_BLOOD=0: pass.
  - Open with no address, then pw goto <url of /refused>: pass. Exit code 0, switch notice with 'the site answered 403', two GET requests, pw list shows browser: chromium.
  - /limited: pass. One request, no line that starts with '- Browser: chromium.', pw list shows browser: blood.
  - /big (table of 20,000 rows): Blood Browser failed. Exit code of open 0, stderr holds the switch notice with 'the page script failed', two GET requests for /big, pw list shows browser: chromium.
  - /form: pass. After a click on the button, goto of a closed port exits 1, the last line of its error is the dirty line that names click, one POST for /count and one GET for /form, pw list shows browser: blood.
  - State load in a clean session (one cookie for 127.0.0.1): pass. Exit code 0, stdout holds only the Loaded message, stderr holds the switch notice with 'state-load does not run in Blood Browser', pw list shows browser: chromium, pw cookie-list shows the cookie.
  - Names that moved against 9c929f8b2: none found in this slice (dispatch, session state, launch seams and browserOverride exist as the plan names them).
  - Not run: a real-program check of a start failure with a real Blood Browser (a fake daemon start proves it in the unit tests); an HTTPS page; a system without /etc/ssl/certs/ca-certificates.crt.

- Reruns before the last commit: blood-session.spec.ts 3 pass, 0 fail, 0 skipped (its state-load refusal check now runs in a --browser=blood session, because a picked session switches to Chromium on state-load); blood-fallback.spec.ts 6 pass, 0 fail, 0 skipped, with the large page again failing in Blood Browser and switching.
- Reruns with the switch inside the daemon, 2026-12-26, same program and sandbox: blood-session.spec.ts 3 pass, blood-fallback.spec.ts 7 pass, 0 fail, 0 skipped. The new test sends three more commands during a switch; each one ends in the same session.
- Five tests that ran outside the build on 2026-12-25 and 2026-12-26:
  - TLS on loopback: a good certificate loaded, and a wrong host name, an expired certificate, a self-signed certificate and an unknown authority were refused, for a page, a fetch and a frame. Chains, revoked certificates, a DNS name and a real site were not tested.
  - Cold start: 5 of 5 first snapshots failed with no font cache.
  - Start check: in 10 of 10 runs with a new cache, a snapshot call on the blank page failed, a new blank page passed, and the first page of the caller loaded with one request. A plain `eval` did not build the cache.
  - Large page: with a table of 20,000 rows, the snapshot after `goto` failed with `ariaSnapshot: Timeout 5000ms exceeded.`, a later `snapshot` failed with `Page memory limit exceeded`, and the next `goto` of a small page passed.
  - Refusal status: `page.goto` of a page that answers 403 returned a response with status 403 in Blood Browser and in Chromium.

## Consequences

- A switch sends a second GET for the address, so an address whose GET changes data gets two requests.
- A page that is drawn wrong with no error is not noticed.
- A session that is not clean does not switch. The error names the next step.
- After one 429 answer, a later failure on another site also gets no switch. The error says so.
- A large page costs the time of Blood Browser before the switch.
- On a system without `/etc/ssl/certs/ca-certificates.crt`, each HTTPS page goes to Chromium.
- The TLS code of Blood Browser is unaudited, and each HTTPS page of a headless scratch session passes through it.
- A typed password cannot be stopped.
- The check with the real program is not in CI. It runs only in the sandbox command of `docs/DEVELOPER.md`.
- A renamed copy of the program under `DG_BROWSER` is not found, and an attached Blood Browser server is not refused.

## Diagram

```mermaid
flowchart TD
  A[pw open --scratch --headless] --> B{pick: flags, switch, PHI list, program}
  B -- no --> C[Chromium as before]
  B -- yes --> D[Blood Browser plus start check]
  D -- start fails --> E[start notice, Chromium opens the address]
  D -- ok --> F[verb]
  F -- failure of the table, clean session --> G[same daemon: Chromium in place of Blood Browser, address, verb one time]
  F -- failure, session not clean --> H[stay, dirty line, no second run]
  F -- ok --> F
```

## Other options

- Blood Browser as the first entry of `pickLaunch`. Each internal caller would get it, with a profile and a PHI flag that it was not shown to honor.
- A switch by the client, which closes the Blood session, frees the key and starts a new Chromium daemon. It was built first. Five review rounds found races in it: other commands, another `pw open` and a saved session with the same name could act while the key was free, and a lease between the client and two daemons did not close each gap.
- A switched session that stays open when a site joins the list during the switch. It was built first. Each part of a reply (address, load text, result, cause, file names) needed its own check, and five review rounds found one more part each time.
- A carry of cookies and storage so that a session that is not clean can switch. The current address can be the result of a click, and a cookie that the caller set would move between engines with no word to the caller.
- A 429 limit for each address, which a good load of that address clears. It was built first. Redirects, fragments, address changes by the page and stalled loads each needed one more rule, and review found a gap in each. The limit for the session refuses some switches that would be safe, and it has no such gap.
- A retry with another user agent after a 403. It changes the identity of the browser to pass a refusal.
