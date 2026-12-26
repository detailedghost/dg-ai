---
covers: ["pkg/skills-cli/src/pw/core/phi-allow.ts","pkg/skills-cli/src/pw/core/phi-ask.ts","pkg/skills-cli/src/pw/core/cookies.ts","pkg/skills-cli/src/pw/daemon.ts","pkg/skills-cli/src/pw/core/session.ts","pkg/skills-cli/src/pw/core/dispatch.ts","pkg/extension/lib/background/site-allow-prompt.ts","pkg/extension/lib/background/pw-ext.ts","pkg/extension/lib/features/prompt-page.ts","pkg/extension/entrypoints/options/browser-automation-section.ts","pkg/common/src/pw-ext-format.ts","native/src/Dg.Daemon/Wire/PwExtFormat.cs"]
---

[ADR 0079](../../docs/adr/0079-the-person-can-allow-one-listed-site-in-dgs-own-browser-and-decides-on-shared-logins.md)

- Only `goto` and `tab-new` ask, through the `dg-site` verb. Give the verb no member that carries an answer, a scope, a duration or a PHI choice. A page, a redirect or a frame never asks.
- Answer in the popup only. `requestDgBrowser` must not read or write `control.allowed`, a grant, `admit`, `keep` or a PHI mark, and it reads a `phi` answer as No.
- Keep the allowance in the memory of the pw daemon (`createAllowFlow`). Do not write it to the session record. Drop any answer whose text is not `dgSiteAnswer` of this question (id, entry, browser session, site), and check the launch count before it applies. End the allowance when its entry leaves the list.
- Join the questions of several dg browsers for one entry into one popup. Count an Allow only for the browser session that the popup names; give the others a fixed refusal with no hold.
- Relaunch through `openSession` with `withAllowances`. Cookies, state files, `network`, traces and `run-code` read `PhiList.all`, the whole list, so an allowance never shows a login value.
- A No, a closed popup or a timeout holds the entry for 10 minutes in the extension, keyed by kind and entry only. Nothing an agent sends is part of the key.
- Check `alive` before a verb when the last answer is older than `ALIVE_MS`, and on a timer. Any failure ends the allowance and relaunches with the full block.
- Keep `clearSharedLogins` in `core/cookies.ts` the one place that clears a shared login and copies it into memory. Never write the copy to disk, a log, a reply or a trace. Put back only what no other listed entry shares.
- Turn "Always allow shared logins" on only from the popup. The options page may turn it off and never on.
- Write no refusal text that tells an agent to change the list.
