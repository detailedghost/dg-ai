# pw --ext reaches iframes, and fills a password from a stored credential the agent never sees

Status: Accepted (implemented on branch `feature/pw_ext_iframes`)
Date: 2026-11-30
Topic: Skills

Related: [ADR 0035](0035-pw-ext-real-browser.md), [ADR 0041](0041-pw-ext-unmask.md),
[ADR 0045](0045-pw-ext-driving-banner-and-sites.md), [ADR 0051](0051-pw-ext-network.md),
[ADR 0060](0060-pw-auto-mode-and-ext-verbs-for-the-real-browser.md).

## Context

- `pw --ext` acted on the top document only. Sign-in and vault panels often live in iframes, some cross-origin.
- A password fill needs an unmask grant keyed to one origin and one tab group. Nothing said which origin an iframe
  password belongs to.
- `fill --value-env` keeps a password out of output, but the agent still holds it. ADR 0051 let the extension write a
  value to the daemon store and forbade it to read one back.

## Decision

- Iframes. `snapshot` walks every frame of the tab and nests iframe content under its `- iframe` line. A ref inside
  the Nth frame is `f<N>e<M>`, the plain pw form. N counts frames from 1 in frame-tree order. `click`, `count`,
  `fill`, `upload`, `hover`, `dblclick`, `check` and `uncheck` take these refs. `drag` does not. The extension adds
  the Chromium-only `webNavigation` permission to list frames and their parents.
- Every frame is checked on its own URL before it is read or acted on: web page, mailbox, `phiSites` and session PHI
  marks, and the session site allow list. A frame that fails is not read and shows `[not read: <reason>]`. An
  injection binds to the document id that was checked, and to its URL, so a frame that navigates after the check is
  refused.
- Iframe elements are paired with frames by identity, in this order: the complete `src` against the frame URL plus size,
  the complete URL, the URL without its query plus size, that URL, then size. Frame order is the last fallback, only
  for frames those keys cannot tell apart. Such a guessed pairing is shown as `[ambiguous frame: read only]`; `click`,
  `fill`, `upload`, `credential fill`, pointer and input verbs refuse refs inside it, and `count` still reads it. Trusted input also treats an iframe that a redirect could swap with an equal-sized sibling as ambiguous.
- Every wait between a check and an injection revalidates the tab (still in the agent's group, same page), the grant
  and the abort signal, or carries the validated document binding into the injection.
- Grants. A password fill into a frame needs a frame grant for that frame's own origin, asked of the person with a
  prompt that names the iframe origin and the top page. Frame grants are stored apart from page grants, so neither
  covers the other. `unmask --off` ends every grant of the tab group.
- Stored credentials. `fill <ref> --credential pw/<site>/<name>` sends only the name. The extension resolves the
  target document, requires it to be `https` (or `http` on `localhost`, `127.0.0.1`, `[::1]`), requires the credential's
  site to equal the target frame's own site, and requires that document's grant. Only then, with the abort signal rechecked, it sends one `pw-ext-credential-read` frame to the
  daemon, which answers with `pw-ext-credential-value` on that extension socket of an active session, only for
  names under `pw/` that the frame validator accepts. The value is held for masking, filled from the page side, and
  never sent to the CLI. The reply says only what was filled.
- Extra sites. A `pw/` credential may list more sites in `meta.fillSites` (up to eight registrable domains), which
  only `dg credentials set` takes; an intake request that carries it is refused. The read frame names the target site.
  The daemon sends a value only when that site is the bound site or listed, and a `check` read answers allowed or
  refused with no value. The extension checks first, then asks the person on every fill, naming the credential's site
  and the target site, even while a grant holds. It applies to a top page and to an iframe, and the answer stores no grant: it covers that one
  fill for two minutes at most.
- This changes ADR 0051: the extension peer can read a `pw/` value, but only the one named, only for a document
  that holds its own grant, and only into that page.

## Consequences

- Each credential fill needs two human steps that exist already: storing the value with a hidden prompt, and
  approving the origin. A mismatch refuses and names both sites.
- A page the agent drives can read the value once the fill runs, as with `--value-env`. The gain is that the agent,
  the CLI, its argv, env, stdin, logs and every reply never hold it.
- The extension needs `webNavigation`. It shows no new warning beyond `tabs` on Chromium.
- Binding uses the registrable domain in the stored name. Two origins of one registrable domain share a binding.
- An agent can still run `credentials set` with a value of its own and a `fillSites` it chooses. That stores a value the
  agent already knows, so it exposes nothing, and a fill still needs the person's answer.

## Diagram

```mermaid
sequenceDiagram
    participant C as dg-skills pw --ext
    participant D as daemon
    participant X as extension
    participant F as target frame
    C->>X: fill ref --credential pw/site/name (name only)
    X->>X: https, site match, grant checks
    X->>D: pw-ext-credential-read
    D-->>X: pw-ext-credential-value
    X->>F: fill the value from the page side
    X-->>C: reply says only what was filled
```

## Other options

- Push the value inside the relayed request: it sends the value even when the extension then refuses on a mismatch.
- Bind with a `site` meta on the record: it changes the credential record format.
