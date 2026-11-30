# pw --ext sends trusted input through the debugger, as an opt-in optional permission

Status: Accepted (implemented on branch `feature/pw_ext_iframes`)
Date: 2026-11-30
Topic: Skills

Related: [ADR 0035](0035-pw-ext-real-browser.md), [ADR 0041](0041-pw-ext-unmask.md),
[ADR 0045](0045-pw-ext-driving-banner-and-sites.md), [ADR 0062](0062-pw-ext-iframes-and-fill-from-a-stored-credential.md).

## Context

- `pw --ext` clicks with events built in script, so `isTrusted` is false. Some pages, such as the LastPass "Add" menu,
  ignore them and open only for a real click.
- The only way a Chromium extension can send events the page treats as real is `chrome.debugger` with
  `Input.dispatchMouseEvent`, `Input.dispatchKeyEvent` and `Input.insertText`.
- `debugger` is a strong permission: with it an extension could evaluate script or read the network of any tab.

## Decision

- Add `debugger` to `optional_permissions` on Chromium, never to `permissions`. An install keeps today's prompt.
- `--trusted` is a flag on `click`, `dblclick`, `hover`, `type` and `press`. Without it nothing changes. `fill`,
  `check`, `uncheck` and `drag` do not take it. `trusted --off` ends the approvals.
- The first trusted action per site and session opens the approval window. Its Allow click calls
  `permissions.request({ permissions: ["debugger"] })`, so the browser's own prompt comes from the person's gesture.
  A refusal, a deny or a timeout sends nothing. The approval is stored per session and origin, with a page and an
  iframe of one origin kept apart, as unmask grants are. It ends on `trusted --off`, `unmask --off` or when the tab
  group closes.
- One action attaches the debugger, sends input commands and detaches in finally. The extension calls only `attach`,
  `sendCommand` with the three `Input.*` methods, and `detach`. It never calls `Runtime.evaluate`, a network method or
  any command that reads page data.
- Coordinates are the element's center in the top viewport. For an iframe the extension adds the position of each
  iframe up to the top document, borders included, using the frame placement of the last snapshot. It refuses an
  element that is not visible in the viewport after scrolling, and a frame under a CSS scale, rotation or skew.
  Before it uses the placement it pairs the frame with its iframe element again and refuses if that changed. Before the
  attach and right before the first mouse press it hit-tests the point in the target's document, through open shadow
  roots, and refuses when the hit element is neither the target nor inside it.
- Before the attach and before every command the extension reruns the tab, group, URL, approval, frame gate (protected
  sites, allowed sites, document binding) and abort checks through `guardedInject`.

## Consequences

- Chrome shows its debugging bar for the moment each action takes. It cannot be hidden, and the approval text says so.
- `type` and `press` reach the focused element, which may be in an iframe, under the approval of the top page's origin.
- Trusted input is still input: a page that the agent is allowed to drive can be clicked as a person would click it.
  The approval is the person's answer to that.
- Making `debugger` a required permission, or letting the extension use any other debugger command, would need a new
  record and the owner's decision.

## Other options

- Required `debugger` permission: every install would show a stronger prompt for a feature few calls use.
- Synthetic event sequences only: pages that check `isTrusted` stay out of reach.
