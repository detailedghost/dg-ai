# Blood Browser

Blood Browser is a small headless browser. dg uses it first for one kind of open and falls back to Chromium.

## When dg uses it by itself

dg picks Blood Browser by itself only for a headless --scratch open. Pass --browser=blood only when the human asks for Blood Browser.

All of these must be true: the session is local and headless (on WSL, each `--scratch` open is), `--scratch` is set, none of `--browser`, `--from`, `--profile` and `--wsl-headed` is set, `DG_BROWSER` and `DG_VERIFY_BROWSER` have no value, `pw.blood` is on, `[pw] phi_sites` is empty, and the program is found. When one is false, the open runs as it did before and prints nothing about Blood Browser.
The program is `DG_BLOOD_BROWSER`, then `blood-browser` on PATH, then `~/.local/bin/blood-browser`. dg does not check its version beyond the first line of `--version`.

## What never uses it

An open with no `--scratch` (a persistent profile, also `dg pw open --headless`), `--profile`, `--from`, the Windows browser on WSL, and `pw attach`. Also `dg demo`, `dg verify`, the layout capture of `dg proto` and `ssms`: they find their browser with the Chromium finders, which never return Blood Browser.

## Install rule

The human installs Blood Browser. An agent does not run its installer, and dg does not download it.

## Turn it off

- `dg config set pw.blood false` for each open.
- `DG_PW_BLOOD=0` for a shell. The variable beats the config key.
- `--browser=chromium` for one open.

## What the open prints

After the opened line, a Blood session prints `- Browser: blood`. `dg pw list` shows `browser: blood` and `profile: <in-memory>`. A Chromium open prints no new text.

## The switch to Chromium

dg opens the same address one time in the regular headless Chromium, and only while that repeats no action of yours, when:

- Blood Browser does not start or fails its start check.
- `pw state-load` runs. It never runs in Blood Browser.
- A `goto` fails with a `net::ERR_` error or a timeout.
- The page script fails with `Page memory limit exceeded` or a timeout, as on a very large page. A timeout of `snapshot <element>` or `screenshot <element>` starts nothing, because the element can be missing.
- A page crashes inside a verb.
- A `goto` gets status 403, and that document is still the last one of the page that the `goto` used. A 403 page that opened another tab starts nothing.

A read verb that fails in another tab than the one of your last `goto` starts nothing: Chromium would load the address of the wrong tab.

Status 429 and each other status start nothing by themselves. A 429 answer is final for the session: after one main document of the session answered 429, in any tab and also through a redirect or a page that goes there by itself, dg never switches that session, whatever address, load or failure comes later. A verb that then fails for one of these reasons ends with the 429 line below, and a new `pw open` starts fresh. When a `goto` fails before the main document answers (a network error, or a timeout with no answer), dg cannot know the status, and a switch loads that address again. dg never retries a 429 answer. dg sets no user agent, hides no automation mark and waits before no retry.

A session is clean while it ran only `goto` and these read verbs: `goto`, `snapshot`, `screenshot`, `pdf`, `console`, `network`, `tab-list`, `cookie-list`, `cookie-get`, `localstorage-list`, `localstorage-get`, `sessionstorage-list`, `sessionstorage-get`. Only a clean session switches. The session then closes Blood Browser, opens Chromium in its place, loads the last address that you gave, and runs the failed verb one time. The session name does not change. A failed verb that takes an element ref (`snapshot e12`, `screenshot aria-ref=e12`) is not run again: the ref can name another element in Chromium, so dg loads the address and you take a new ref. A command that you send during a switch waits and then runs in Chromium; with an element ref from before, it is refused with the ref line below. So is a `pw-code` call that waited (`<ref>` is then `with this code`). A switch carries the address only: no cookie, no storage, no tab and no history. A session switches at most one time. A session opened with `--browser=blood` never switches: the reply is the error of the engine.

A switch loads the address again with GET, so an address whose GET changes data on the server gets two requests.

After a switch, element refs from before are stale: run `pw snapshot` again.

When a verb outside the clean list ran (`click`, `fill`, `eval`, `cookie-set`, and each other verb), dg stays in Blood Browser, runs nothing again and adds the dirty line below to the error (after a 429 answer, the 429 line). Follow its `Next:` step.

## Texts

Start notice, on stderr, when Blood Browser does not start:

    - Browser: chromium. Blood Browser did not start (<detail>), so dg opened this session in Chromium.

Switch notice, on stderr. The address part is empty for `goto` and when no address is known. The notice never holds the address itself, because the address can hold a secret. For each other verb with an address it is `, after it loaded the last address again`:

    - Browser: chromium. dg left Blood Browser (<reason>) and ran pw <verb> one time in Chromium<address part>. Element refs from before are stale.

The reasons are `state-load does not run in Blood Browser`, `the page did not load: net::ERR_<CODE>`, `the page did not load: timeout`, `the page script failed`, `the page crashed` and `the site answered 403`.

Dirty line, the last line of the error:

    dg stayed in Blood Browser (<reason>): pw <dirty verb> already ran in this session, and a switch to Chromium would lose its effect or repeat an action. dg did not run pw <verb> again. Next: run pw close, open with --scratch --headless --browser=chromium, and check what the earlier steps changed before you do one again.

429 line, the last line of the error of a verb that fails for one of these reasons after a page answered 429:

    dg stayed in Blood Browser (<reason>): a page answered 429 in this session, so dg does not switch it to Chromium. dg did not run pw <verb> again. Next: give the site time, then start fresh with pw open.

Ref line, when a verb names an element ref from Blood Browser:

    dg left Blood Browser (<reason>) and did not run pw <verb> <ref>: a ref from Blood Browser can name another element in Chromium. Next: take a new ref from the snapshot of this page and run pw <verb> again.

Dialog line, when a dialog is open in Chromium directly before the verb runs again:

    dg left Blood Browser (<reason>) and loaded the last address again in Chromium, but a dialog is open there, so dg did not run pw <verb>. Next: run pw dialog-accept or pw dialog-dismiss, then run pw <verb> again.

Tab line, when the page that dg loaded again is not the current tab directly before the verb runs again:

    dg left Blood Browser (<reason>) and loaded the last address again in Chromium, but that page opened another tab or closed, so dg did not run pw <verb>. Next: run pw tab-list and pw tab-select, then run pw <verb> again.

No Chromium installed:

    dg stayed in Blood Browser (<reason>): it found no Chromium-family browser. Next: ask the person before you run dg pw install-browser.

The address did not load again. Run `pw goto` to see the cause:

    The last address did not load in Chromium, so dg did not run pw <verb>. Next: run pw goto with the address again.

Chromium did not start after the switch:

    dg left Blood Browser (<reason>), but Chromium did not start. No session is open.

A site joined `[pw] phi_sites`, or the list could not be read, during the switch. The session is closed, and this is the whole reply. When dg saved files while the verb ran, the line also names them, so that you delete them:

    The list in [pw] phi_sites changed or could not be read while dg moved this session from Blood Browser to Chromium, so dg ended the session. Next: open a new session with pw open.

A page answered 429 while Blood Browser closed. The session is closed, and Chromium loads nothing:

    dg left Blood Browser (<reason>), but Chromium did not start. No session is open.
    a page answered 429 while Blood Browser closed. Next: give the site time, then start fresh with pw open.

A `pw close` during the switch ends the session, and the verb that asked for the switch gets the `is not open` text.

When the Blood Browser process ends, its daemon closes the session. The next verb gets the error of the engine or `is not open`, and dg starts no browser by itself.

## What `--browser=blood` refuses

It is local, headless, scratch and has no profile. `--profile`, `--from` and `--wsl-headed` exit 2:

    --browser=blood does not take --profile: dg puts no profile into Blood Browser.
    --browser=blood does not take --from: dg puts no saved login into Blood Browser.
    --browser=blood does not take --wsl-headed: Blood Browser has no window.

Without `--headless`, dg prints one notice on stderr:

    Blood Browser has no window: this session runs headless.

`pw state-load` is refused:

    pw state-load is refused in a Blood Browser session: dg puts no saved login into Blood Browser.

When `[pw] phi_sites` is empty and the program is missing, `--browser=blood` exits 3 with one of these:

    Blood Browser not found. Tried:
      DG_BLOOD_BROWSER (unset)
      blood-browser on PATH
      <home>/.local/bin/blood-browser
    dg does not download Blood Browser. Next: ask the person to install it from https://bloodbrowser.context.dev/ , or set DG_BLOOD_BROWSER to the path of the blood-browser program.
    DG_BLOOD_BROWSER is set to <path>, but no file is there. Next: correct the path or unset DG_BLOOD_BROWSER.
    <path> is not Blood Browser: the first line of its --version output is not 'blood-browser <version>'. Next: set DG_BLOOD_BROWSER to the blood-browser program, or remove the other program from PATH.
    Blood Browser has no Windows build. Next: use --browser=chrome, chromium or msedge, or run dg in WSL.

## `DG_BROWSER` on Blood Browser

dg refuses a `DG_BROWSER` or `DG_VERIFY_BROWSER` that points at Blood Browser, because that path would give it a profile and saved states:

    dg: <variable> points at Blood Browser. dg starts Blood Browser by itself for a headless --scratch open, or with dg pw open --browser=blood. Next: unset <variable>.

dg knows the program by the file name `blood-browser`, in capital or small letters, of the path, of each symbolic link on the way, or of the file at the end, and also when `DG_BLOOD_BROWSER` names the same file. It starts no program for this check.

## PHI rule

Blood Browser does not start while `[pw] phi_sites` is not empty: dg cannot keep it off the listed sites. No approval changes that. A headless scratch open then uses Chromium with its block. dg reads the list before it looks for the program, so `pw open` does not run `blood-browser` at all then. `--browser=blood` prints this and exits 1, also when the program is missing or the list cannot be read:

    Blood Browser does not start while [pw] phi_sites is not empty: dg cannot keep it off the listed sites. Next: use Chromium, Chrome or Edge.

A Blood session that runs when a site joins the list refuses each verb but `close`, and dg keeps no download of that site. dg does not close it and does not move it to Chromium. When a site joins during a switch, dg ends the session (see Texts). A Blood session that is not in a switch prints:

    pw runs nothing in this Blood Browser session while [pw] phi_sites is not empty: dg cannot keep it off the listed sites. Next: run pw close, then use Chromium, Chrome or Edge.

## Sign in

When the open line says - Browser: blood, do not sign in to a site: dg cannot stop a typed password. For a site that needs a sign-in, open with --browser=chromium.

## TLS

dg tested the certificate checks of Blood Browser 0.1.1 (linux-x64) on loopback only, on 2026-12-26: a good certificate loaded, and a wrong host name, an expired certificate, a self-signed certificate and an unknown authority were refused, for a page, a fetch and a frame.

Not tested: intermediate certificate chains, revoked certificates, a certificate for a DNS name, a real site, and each other version or build of Blood Browser.

Blood Browser 0.1.1 reads its trusted authorities from /etc/ssl/certs/ca-certificates.crt only and ignores SSL_CERT_FILE. On a system without that file (another Linux, macOS), it has no trusted authority, so an HTTPS load fails there with a certificate error, and dg then loads the page one time in Chromium while the session is clean. Turn Blood Browser off on such a system. An HTTPS load on such a system was not tested.

## Attach

pw attach is not changed: dg treats a Blood Browser server that a person starts as each other attached browser. dg refuses the attach while [pw] phi_sites is not empty. With an empty list, pw state-load works in that browser, because dg did not start it.

## Limits

- Version 0.1.1 is pre-alpha, its TLS code is not audited, and it is the only version that dg tested (linux-x64). dg does not check the version.
- It has no window.
- A screenshot or a PDF differs from Chromium in fonts, form controls and page width.
- A page that is drawn wrong with no error is not noticed.
- A session gets no profile from dg, and the temporary directory that Playwright gives to the program is removed when the session closes (a daemon that is killed can leave it in the temporary folder).
- A large page costs the time of Blood Browser before the switch.
