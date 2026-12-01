# pw --ext sends trusted input through the debugger, behind a per-call flag and an approval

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
- Chrome lists `debugger` among the permissions that cannot be optional, so `permissions.request` always fails for it.

## Decision

- Add `debugger` to `permissions` on the Chromium build, and leave it out of Firefox. Chrome shows its warning on
  install and, for store users, on the update that adds it. There are no optional permissions.
- `--trusted` is a flag on `click`, `dblclick`, `hover`, `mousewheel` (optionally `--on <target>`, else the viewport
  center), `type` and `press`. Without it nothing changes. `fill`,
  `check`, `uncheck` and `drag` do not take it. `trusted --off` ends the approvals.
- Approvals are per input kind, site and session: one MOUSE approval covers click, dblclick, hover and the wheel, and one
  KEYBOARD approval covers type and press. The first trusted action of a kind per site and session opens the approval window. A deny or a timeout sends nothing. The
  guards that remain are the `--trusted` flag on each call and this approval; the permission itself guards nothing. The approval is stored per session and origin, with a page and an
  iframe of one origin kept apart, as unmask grants are. It ends on `trusted --off`, `unmask --off` or when the tab
  group closes.
- One action attaches the debugger, sends input commands and detaches in finally. The extension calls only `attach`,
  `sendCommand` with the three `Input.*` methods, and `detach`. It never calls `Runtime.evaluate`, a network method or
  any command that reads page data.
- Coordinates are the element's center in the top viewport. For an iframe the extension adds the position of each
  iframe up to the top document, borders and padding included, using the frame placement of the last snapshot. It refuses an
  element that is not visible in the viewport after scrolling, and a frame under a CSS scale, rotation, skew or zoom, or one that a redirect could swap with an equal-sized sibling.
  Before it uses the placement it pairs the frame with its iframe element again and refuses if that changed. Before the
  attach and right before every later command it hit-tests the point in the target's document, through open shadow
  roots, and refuses when the hit element is neither the target nor inside it, or is an iframe, frame, object or embed.
  A selector must match one element across the page and open shadow roots.
- Before the attach and before every command the extension reruns the tab, group, URL, approval, frame gate (protected
  sites, allowed sites, document binding) and abort checks through `guardedInject`.

- `--at <x>,<y>` aims trusted click, dblclick, hover and wheel at a point of the top viewport, for pages whose drawn control
  has no addressable element. It excludes a ref, is refused outside the viewport or over an iframe, frame, object or embed (as is the untargeted wheel), is tested again before every command, shares the MOUSE
  approval of the top page's origin, and reports what is at the point from a read of tag, id, role and label only.
  `screenshot` states the scale from image pixels to those CSS pixels.
- `pick --trusted` opens the list with page events and hands the option to a trusted click.

## Consequences

- Chrome shows its debugging bar for the moment each action takes. It cannot be hidden, and the approval text says so.
- While a frame of another extension (a `chrome-extension://` URL) is on the page, Chrome refuses the debugger attach. The
  extension answers with a plain refusal that nothing was sent, detaches, and leaves no state.
- `type` and `press` reach the focused element. The extension follows the focus through iframes, runs the site, grant and
  protected-site checks of the frame that holds it, asks for the KEYBOARD approval on that frame's origin, checks every frame
  before probing it, reads closed shadow roots through `chrome.dom.openOrClosedShadowRoot`, and checks the focus again
  after the attach and right before each command that is not a release. It refuses when it cannot tell which frame
  holds the focus, when the frame list is capped or shorter than the iframe elements the parent reports, or when a
  shadow host cannot be read.
- Trusted input is still input: a page that the agent is allowed to drive can be clicked as a person would click it.
  The approval is the person's answer to that.
- Letting the extension use any other debugger command would need a new record and the owner's decision.

- The recheck and the dispatch are two calls, so a page script can still move focus or cover the target in that gap.
  The extension keeps the gap to one page round trip. A press that was sent always gets its release, even when a later
  step is refused, and the reply then says part of the input was sent.

## Diagram

```mermaid
sequenceDiagram
    participant C as dg-skills pw --ext
    participant X as extension
    participant T as tab
    C->>X: verb --trusted
    X->>X: per-kind approval (MOUSE or KEYBOARD)
    X->>X: frame and aim checks
    X->>T: chrome.debugger attach
    X->>X: recheck aim, grant, tab
    X->>T: Input.dispatch*
    X->>T: release held presses
    X->>T: detach
    X-->>C: reply
```

## Other options

- Optional `debugger` permission: Chrome does not allow it, so the request always fails.
- Synthetic event sequences only: pages that check `isTrusted` stay out of reach.
