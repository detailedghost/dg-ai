---
covers: ["pkg/extension/lib/background/frames.ts","pkg/extension/lib/background/pw-ext.ts","pkg/common/src/pw-ext-credential-format.ts","pkg/dg-daemon/src/server/frame-handlers.ts"]
---

[ADR 0062](../../docs/adr/0062-pw-ext-iframes-and-fill-from-a-stored-credential.md)

- Name a frame ref `f<N>e<M>`; N counts frames from 1 in frame-tree order. Never inherit a page grant into a frame or a frame grant into the page.
- Check every frame on its own URL (web page, mailbox, PHI, allowed site) before reading or acting; inject into the checked document id and URL.
- Pair iframe elements with frames by src and size; use order only for ties.
- `fill --credential pw/<site>/<name>` sends only the name; the extension checks site binding and the target's grant, then reads one value with `pw-ext-credential-read`.
- The daemon answers a credential read only on the extension socket of an active session, only for `pw/` names; never log or forward the value.
- Let a person list extra fill sites in `meta.fillSites` with `credentials set` only; refuse it in intake. The daemon checks the target site before sending a value; a check read sends none.
- Ask the person on every fill into an extra site, naming the credential's site and the target site; extra sites apply to a top page and to an iframe, the answer stores no grant.
