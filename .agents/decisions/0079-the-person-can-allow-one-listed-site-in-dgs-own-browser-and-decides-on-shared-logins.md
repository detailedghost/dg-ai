---
covers: ["pkg/skills-cli/src/pw/core/phi-allow.ts","pkg/skills-cli/src/pw/core/phi-ask.ts","pkg/skills-cli/src/pw/core/cookies.ts","pkg/skills-cli/src/pw/daemon.ts","pkg/skills-cli/src/pw/core/session.ts","pkg/skills-cli/src/pw/core/files.ts","pkg/skills-cli/src/pw/core/phi-guard.ts","pkg/skills-cli/src/utils/phi-block.ts","pkg/skills-cli/src/utils/phi-probe.ts","pkg/skills-cli/src/pw/core/dispatch.ts","pkg/extension/lib/background/site-allow-prompt.ts","pkg/extension/lib/background/pw-ext.ts","pkg/extension/lib/background/dg-browser-use.ts","pkg/skills-cli/src/pw/commands/network/run.ts","pkg/extension/lib/features/prompt-page.ts","pkg/extension/entrypoints/options/browser-automation-section.ts","pkg/common/src/pw-ext-format.ts","native/src/Dg.Daemon/Wire/PwExtFormat.cs"]
---

[ADR 0079](../../docs/adr/0079-the-person-can-allow-one-listed-site-in-dgs-own-browser-and-decides-on-shared-logins.md)

- Only `goto` and `tab-new` ask, through the `dg-site` verb. Give the verb no member that carries an answer, a scope, a duration or a PHI choice. A page, a redirect or a frame never asks.
- Answer in the popup only. `requestDgBrowser` must not read or write `control.allowed`, a grant, `admit`, `keep` or a PHI mark, and it reads a `phi` answer as No.
- Keep the allowance in the memory of the pw daemon (`createAllowFlow`). Do not write it to the session record. Drop any answer whose text is not `dgSiteAnswer` of this question (id, entry, browser session, site), and check the launch count before it applies. End the allowance when its entry leaves the list.
- Join the questions of several dg browsers for one entry into one popup. Count an Allow only for the browser session that the popup names; give the others a fixed refusal with no hold.
- Relaunch through `openSession` with `withAllowances`. Cookies, state files, `network`, traces and `run-code` read `PhiList.all`, the whole list, so an allowance never shows a login value.
- A No, a closed popup or a timeout holds the entry for 10 minutes in the extension, keyed by kind and entry only. Nothing an agent sends is part of the key.
- Check `alive` before a verb when the last answer is older than `ALIVE_MS`, after the verb and before its reply, before `apply` adds an Allow, and on a timer outside the verb queue. Any failure ends the allowance and relaunches with the full block at once. Drop the reply of a verb that ran while an allowance ended. Serialize relaunches. End all allowances when config.toml changes (mtime, size or inode).
- Keep `clearSharedLogins` in `core/cookies.ts` the one place that clears a shared login and copies it into memory. Never write the copy to disk, a log, a reply or a trace. Put back a login only as a host-only, session-only, HttpOnly cookie for the host that the person named, only when no other listed entry shares it; hide it from cookie, state and network reads; end it with the approval and with the launch. Never widen it to the parent domain.
- Turn "Always allow shared logins" on only from the popup. Store it signed with a live nonce; an unsigned or damaged value is off. The options page may turn it off and never on. Keep the list of sessions that hold access in dg's browser in the extension; Stop, Revoke all, Unpair and Turn off remove from it.
- While the list is not empty, `network` shows a request header value only for the names in `SHOWN_HEADERS`, and refuses `--request-body`.
- Key each approval by asking session, kind, entry and host. Remove the cookie with the last owner of its entry and host. Do not let a session with no own Yes open a host that uses the login of another one.
- While an entry is allowed, keep each other host below `sharedParent` closed (flag, probe, guard, fresh cache, agent routes, service worker stores) until a Yes for that host. Take the parent domain from the browser, never from a string rule. Make no `EXCLUDE` rule for a host that a listed entry still blocks.
- Write every file of a verb through `writePrivate`, `publishPrivate` or `publishStaged`, so `trackWrites` can undo it when the reply is dropped.
- Run `purgeSessionCookies` before the probe and before any page at each start with a kept profile and a list that is not empty. Test it with full Chromium; the headless shell writes no session cookie.
- In the extension a removal wins: go through `createDgBrowserUse` (`alive`, `refuses`, `record` with the start time of the question).
- Open at most one question per asking session and three in total; the rest get the busy refusal with no hold.
- Write no refusal text that tells an agent to change the list.
