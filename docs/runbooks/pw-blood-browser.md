---
title: pw Blood Browser
purpose: Tell which browser a pw session runs in, turn Blood Browser off, and act on the start notice, the switch notice and the stayed line.
owner: dg maintainers
last_verified: 2026-12-27
tags:
  - team:dg
  - component:pw
  - type:cli
---

# pw Blood Browser

- [What it does and who uses it](#what-it-does-and-who-uses-it)
- [Config and secrets](#config-and-secrets)
- [Deploy](#deploy)
- [Verify](#verify)
- [Operate](#operate)
- [What to do on errors](#what-to-do-on-errors)
- [Roll back](#roll-back)
- [FAQ](#faq)
- [Owners](#owners)

## What it does and who uses it

`dg pw open --scratch --headless` runs Blood Browser first when it is installed, and falls back to the regular headless Chromium one time when Blood Browser fails in a way that a clean session can survive. Agents and people who open a page that needs no sign-in use it. See [pw](../pw.md#blood-browser) and ADR 0083.

## Config and secrets

| Name | Kind | Lives in | Controls |
|---|---|---|---|
| `pw.blood` | Setting | `config.toml` | `false` turns Blood Browser off for each open. Default `true`. |
| `DG_PW_BLOOD` | Env var | The shell | `0` or `1`. It beats `pw.blood`. |
| `DG_BLOOD_BROWSER` | Env var | The shell | The path of the program. |
| `--browser=chromium` | Flag | `dg pw open` | Chromium for one open. |

No secret lives here. dg never downloads Blood Browser: the person installs it.

## Deploy

Nothing to deploy. A machine with no `blood-browser` program runs as before.

## Verify

1. Read the lines of the open. A Blood session prints `- Browser: blood` after the opened line. A switch prints a line that starts with `- Browser: chromium.` on stderr.
2. Run `dg pw list`. Each session shows `browser: blood` or `browser: chromium`.
3. Run `dg doctor pw`. The `blood` line gives the path and version, and says if dg uses it first or why not. A program that dg found but cannot use gives a warning with the reason.

## Operate

- **Turn it off for good:** `dg config set pw.blood false`.
- **Turn it off for one shell:** `export DG_PW_BLOOD=0`.
- **Turn it off for one open:** `dg pw open --scratch --headless --browser=chromium <url>`.
- **Use it one time while it is off:** `dg pw open --browser=blood <url>`. Only on a human request.

## What to do on errors

| Line | Meaning | Next step |
|---|---|---|
| `- Browser: chromium. Blood Browser did not start (<detail>), so dg opened this session in Chromium.` | Blood Browser did not start or failed its start check. The open ran in Chromium. | Nothing. If it repeats, run `dg doctor pw` and check the program. |
| `- Browser: chromium. dg left Blood Browser (<reason>) and ran pw <verb> one time in Chromium...` | A clean session failed and dg ran the verb one time in Chromium. | Run `pw snapshot` again: element refs from before are stale. |
| `dg stayed in Blood Browser (<reason>): pw <dirty verb> already ran...` | A verb that can change state ran, so dg did not run anything again. | Run `pw close`, open with `--scratch --headless --browser=chromium`, check what the earlier steps changed, then do the step again. |
| `dg stayed in Blood Browser (<reason>): a page answered 429 in this session...` | A page of this session answered 429, so dg never switches this session. | Give the site time, then run `pw open` again: a new session starts fresh. |
| `dg left Blood Browser (<reason>) and did not run pw <verb> <ref>...` | The verb names an element ref of Blood Browser, which can name another element in Chromium. | Run `pw snapshot`, take a new ref, and run the verb again. |
| `dg left Blood Browser (<reason>) and loaded the last address again in Chromium, but a dialog is open there...` | The page opened a dialog before the verb could run. | Run `pw dialog-accept` or `pw dialog-dismiss`, then run the verb again. |
| `dg left Blood Browser (<reason>) and loaded the last address again in Chromium, but that page opened another tab or closed...` | The page is not the current tab, so the verb could read another page. | Run `pw tab-list` and `pw tab-select`, then run the verb again. |
| `The last address did not load in Chromium...` | The switch loaded the last address again and it failed. | Run `pw goto` with the address again. |
| `dg stayed in Blood Browser (<reason>): it found no Chromium-family browser.` | There is no Chromium to switch to. | Ask the person before you run `dg pw install-browser`. |
| `dg left Blood Browser (<reason>), but Chromium did not start. No session is open.` | Blood Browser did not close, Chromium did not start, or a page answered 429 while Blood Browser closed. The next line of the error gives the cause. | For a 429 answer, give the site time. For another cause, run `dg doctor pw`. Then open again. |
| `The list in [pw] phi_sites changed or could not be read while dg moved this session...` | A site joined the list, or `config.toml` could not be read, during a switch. dg ended the session and shows nothing from it. | Delete the files that the line names, then run `pw open` again. If the list cannot be read, ask the person to fix `config.toml`. |
| `dg: DG_BROWSER points at Blood Browser.` | A browser variable names Blood Browser. | Unset the variable. |

When the Blood Browser process ends between two verbs, its daemon closes the session. The next verb gives `Browser '<name>' is not open. Run: pw open`. Open again. dg starts no browser by itself.

## Roll back

Set `pw.blood` to `false` or `DG_PW_BLOOD=0`. Each open then uses Chromium. Nothing else changes.

## FAQ

**Does a switch repeat my click?** No. dg switches only while the session ran `goto` and read verbs. After any other verb, it stays and tells you what to do.

**Does Blood Browser see my logins?** No. A session that can hold a login never uses it, and `pw state-load` runs in Chromium after a switch.

## Owners

dg maintainers.
