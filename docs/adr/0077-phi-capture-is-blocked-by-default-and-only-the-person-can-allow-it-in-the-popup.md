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
- `phiDecision` in `pw-ext.ts` stays the one place that decides for a read, a hidden page or a lookup. It asks the allowance store for the exact origin of the address it was given, so each frame is decided by its own origin. Capture paths ask `captureRefusal` of the same gate, which also knows the session flags, the grants and the last config list the daemon sent.
- Only the popup page can give it. The registrar takes `dg-phi-allowance:set` only from the sender `popup.html` of this extension, with no tab and no frame. A test lists the senders it refuses, and a source test lists the files that may call the writer.
- The allowance lives in `storage.session` only: memory, never disk, cleared by a browser restart or an extension reload. It is also cleared by Stop, Revoke, Revoke all and the end of a session. A failed read means no allowance. An allowance wins over `pw.phi_sites`, for this browser only.
- When the allowance ends or narrows, the capture gate answers at once and tells its listeners; a running take and a waiting prototype request are dropped. A pw reply that began under it is dropped by the existing check after the action. A small note in the page and the popup say which allowance is on, and one line says when it ends.
- Agents can see that a site is PHI and which allowance is on, in the refusal text and in the `### Page` block, so they do not try in vain. This tells an agent that the person judged the site and was at the browser. It does not tell the agent what the page holds.
- Local mode gets no allowance. `dg demo` refuses a plan that touches a site in `pw.phi_sites`, refuses when `config.toml` cannot be read, and drops a run that reaches one. `dg proto --ext` refuses such a site in the CLI.

## Consequences

- A person who wants a prototype or a recording of a PHI page does one click in the popup. Nothing an agent can send gives the okay.
- The allowance does not reach a site from `pw.phi_sites` for `dg proto --ext`, because the extension does not get that list for a prototype request. Closing this needs a field on the proto relay frame in both daemons.
- The extension knows `pw.phi_sites` only from the last pw request that carried it, so the recorder and the popup know a config-listed site after the first pw call. Session flags and grants are known at once.
- The popup lists an allowance only for a site the extension knows as PHI, or one that already has an allowance.
- Not covered: `state-save`, local `tracing-*` and `video-*`, `dg verify` screenshots, and a PHI frame inside a recorded page of another origin.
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
