---
covers: ["pkg/extension/lib/background/phi-allowance.ts","pkg/extension/lib/background/phi-indicator.ts","pkg/extension/lib/background/pw-ext.ts","pkg/extension/lib/background/proto.ts","pkg/extension/lib/background/recording.ts","pkg/extension/lib/features/demo-recorder.ts","pkg/extension/lib/features/recording-slot.ts","pkg/extension/entrypoints/review/main.ts","pkg/extension/lib/features/popup.ts","pkg/skills-cli/src/demo/phi.ts","pkg/skills-cli/src/proto/cli.ts","pkg/extension/lib/background/daemon-link.ts","pkg/extension/lib/background/site-allow-prompt.ts","pkg/extension/lib/background/site-key.ts","pkg/extension/lib/background/session-control.ts","pkg/extension/entrypoints/offscreen/main.ts","pkg/common/src/chat-format.ts","pkg/dg-daemon/src/server/frame-handlers.ts","native/src/Dg.Daemon/Sockets/SocketsReducer.Frames.cs"]
---

[ADR 0077](../../docs/adr/0077-phi-capture-is-blocked-by-default-and-only-the-person-can-allow-it-in-the-popup.md)

- Give a PHI allowance only from the popup page, through `registerPhiAllowance` in `phi-allowance.ts`. Add no CLI verb, daemon frame, config key, page message or Web MCP tool that sets it.
- Keep it in `storage.session` only, for one exact origin. A failed read means no allowance. Never copy it to `storage.local`, a group key or a grant.
- Decide a pw read, hide or lookup in `phiRefusal` (`pw-ext.ts`), and a capture path in `captureRefusal` (`phi-allowance.ts`). Add no second check.
- A capture path must refuse before it starts, and drop its result when the allowance ends or the page moves to a PHI site.
- Release a finished take in two steps: `beginRelease`, then `letGo` in the tick of a clean check. Open a stored take only through `openableRecording` with an answer of `openTake`. Never read the marker or the video for a person in another way.
- Local mode has no allowance. Do not add one.
- The config-listed PHI sites come from the `phi-sites` frame of the daemon only. Both daemons send it on connect and after a keepalive that sees a change. Write the list from `daemon-link.ts` and nowhere else. No list, or an unreadable one, refuses every capture and never says "PHI site".
- Judge a `blob:`, `filesystem:` or `view-source:` address and a blank frame through `phiPageAddress`, in every PHI check.
- Check every frame of a tab with `tabRefusal`, not the top URL, in any capture path. Give it one `seen` set for the whole capture, so an origin that the capture showed before still drops it.
- `dg proto --ext` and the CLI decide nothing about PHI. Add no `phiSites` field to a proto frame.
- Make a popup choice name the origin it showed, and refuse it when the tab shows another origin. Let a popup action that loosens a protection name what it showed (Trust this daemon names the daemon id) and never read the live state alone. When the tab changes origin while the popup is open, the popup drops the choices.
- Keep a PHI mark of the person in `storage.session` outside the session flags. Ending a session or dropping a group never removes it. `phiMark` in `pw-ext.ts` asks `siteMarked`, so the same mark refuses pw reads in every session; only "Everything" lifts it. Decide dotted and undotted hosts with `phiSiteOf`.
- Judge the address of a navigation event before reading the tab, in every capture watcher. Add to the stored PHI list only; never remove from it until the browser restarts.
