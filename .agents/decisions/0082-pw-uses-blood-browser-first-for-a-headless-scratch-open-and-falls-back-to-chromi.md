---
covers: ["pkg/skills-cli/src/pw/core/blood.ts","pkg/skills-cli/src/pw/core/blood-fallback.ts","pkg/skills-cli/src/pw/core/browser.ts","pkg/skills-cli/src/pw/core/session.ts","pkg/skills-cli/src/pw/core/dispatch.ts","pkg/skills-cli/src/pw/core/client.ts","pkg/skills-cli/src/pw/core/launch.ts","pkg/skills-cli/src/pw/daemon.ts","pkg/skills-cli/src/pw/commands/open/**","pkg/skills-cli/src/utils/find-browser.ts"]
---

[ADR 0082](../../docs/adr/0082-pw-uses-blood-browser-first-for-a-headless-scratch-open-and-falls-back-to-chromi.md)

- A session whose browser is `blood` is never guardable and never gets an allowance for a listed site. Do not add `blood` to `blocksSites` without a proof, with the real program of that version and build, that the launch flag `--host-resolver-rules` alone blocks each path.
- A Blood session is always `scratch: true` with `profileDir: null` and no `storageState`. The daemon check of the launch spec enforces it, and `state-load` never runs in it.
- `resolveBlood` runs the program for its version. `pw open` and `validateSpec` read `pw.phi_sites` first and do not call it while the list holds a site or cannot be read. Only `dg doctor pw` calls it with each list.
- Blood Browser is found only by `resolveBlood`. Keep it out of `pickLaunch`, `chromiumExecutable` and `findInstalledChromium`, and refuse `DG_BROWSER` and `DG_VERIFY_BROWSER` that point at it.
- dg picks Blood Browser by itself only in `pickBlood`, for a local, headless, scratch open with no `--browser`, `--from` or `--profile`, an empty PHI list and `pw.blood` on.
- The daemon that owns the session does the switch inside its queue of verbs, through `openSession`. Do not free the key, stop the daemon or start a second one for a switch.
- A switch to Chromium runs at most one time for a session and only for a clean session. A verb outside `CLEAN_VERBS` is never run again by dg, and a new verb is not clean until a person adds it to the list with a reason.
- No code changes the identity of a browser to pass a refusal (no user agent, no automation mark, no wait and retry), and a 429 answer never starts a switch.
- After one main document answered 429 (`events.rateLimited`), the session never switches. Do not compare addresses and do not clear the limit.
- A switch completes only while `pw.phi_sites` is empty. `listChanged` in `daemon.ts` is the only gate: before Chromium starts, before each step in Chromium and after the last browser work. It also counts each other read of the list since the verb started, so a list that is empty again does not hide a change. When it is true, end the session and give `LIST_CHANGED_LINE`. Do not filter parts of a reply for this case.
- A 403 page that opened another tab does not switch.
- The dialog check of a switch stays at one place: in `dispatch`, directly before the handler of the second run.
