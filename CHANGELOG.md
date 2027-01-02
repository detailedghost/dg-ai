# Changelog

## v10.17.1 (2027-01-02)

### Fixes

- fix(pw): keep headless calls local and run proto browser steps headless ([#383](https://github.com/detailedghost/dg-ai/pull/383))

## v10.17.0 (2027-01-01)

### Features

- feat(phone): filter stored messages and print readable blocks without jq ([#376](https://github.com/detailedghost/dg-ai/pull/376))

## v10.16.0 (2027-01-01)

### Features

- feat(daemon): add a local settings page for the protected sites ([#375](https://github.com/detailedghost/dg-ai/pull/375))

## v10.15.0 (2027-01-01)

### Features

- feat(skills): limit functions to 4 parameters in the standard-code skill ([#377](https://github.com/detailedghost/dg-ai/pull/377))

## v10.14.0 (2027-01-01)

### Features

- feat(skills): add the standard-code skill ([#374](https://github.com/detailedghost/dg-ai/pull/374))

## v10.13.0 (2027-01-01)

### Features

- feat(phone): run the phone text and read verbs natively and add app prompt hooks ([#362](https://github.com/detailedghost/dg-ai/pull/362))

## v10.12.0 (2027-01-01)

### Features

- feat(pw): let a person allow one listed site in dg's own browser ([#371](https://github.com/detailedghost/dg-ai/pull/371))

## v10.11.1 (2027-01-01)

### Fixes

- fix(demo): wait for the browser to end when the recorder closes at start ([#372](https://github.com/detailedghost/dg-ai/pull/372))

## v10.11.0 (2026-12-31)

### Features

- feat(pw): open headless scratch sessions in Blood Browser first ([#370](https://github.com/detailedghost/dg-ai/pull/370))

## v10.10.0 (2026-12-31)

### Features

- feat(extension): let only the person allow a capture of a PHI site ([#369](https://github.com/detailedghost/dg-ai/pull/369))

## v10.9.0 (2026-12-31)

### Features

- feat(pw): keep dg's own browser off the sites in the phi list ([#367](https://github.com/detailedghost/dg-ai/pull/367))

## v10.8.0 (2026-12-30)

### Features

- feat(snipe): stop at the Shop Pay review page and print a notice before each run ([#363](https://github.com/detailedghost/dg-ai/pull/363))

## v10.7.1 (2026-12-30)

### Fixes

- fix(daemon): stop native credentials exec waiting on a detached grandchild ([#361](https://github.com/detailedghost/dg-ai/pull/361))
- fix(verify): keep every in-progress ring turning on the review board ([#360](https://github.com/detailedghost/dg-ai/pull/360))

## v10.7.0 (2026-12-30)

### Features

- feat(skills-cli): add one off switch for dg notify ([#359](https://github.com/detailedghost/dg-ai/pull/359))

## v10.6.0 (2026-12-29)

### Features

- feat(skills): send a desktop notice when a skill waits on a person ([#358](https://github.com/detailedghost/dg-ai/pull/358))

## v10.5.0 (2026-12-29)

### Features

- feat(skills-cli): add dg notify to show one desktop notice ([#357](https://github.com/detailedghost/dg-ai/pull/357))

### Fixes

- fix(runtime): close leaks and harden the daemon, phone listener, extension and snipe ([#356](https://github.com/detailedghost/dg-ai/pull/356))

## v10.4.0 (2026-12-28)

### Features

- feat(sdlc): add a required cleanup step after the merge ([#354](https://github.com/detailedghost/dg-ai/pull/354))

## v10.3.0 (2026-12-28)

### Features

- feat(extension): add an Allow read-only card to the site prompt ([#352](https://github.com/detailedghost/dg-ai/pull/352))

### Fixes

- fix(skills-cli): guard the verify browser on Windows and prove it on macOS ([#353](https://github.com/detailedghost/dg-ai/pull/353))

## v10.2.1 (2026-12-27)

### Fixes

- fix(skills-cli): stop the verify browser from outliving its run ([#351](https://github.com/detailedghost/dg-ai/pull/351))

## v10.2.0 (2026-12-27)

### Features

- feat(config): read the tray section of config.toml ([#349](https://github.com/detailedghost/dg-ai/pull/349))

## v10.1.0 (2026-12-27)

### Features

- feat(bar): add a polybar and waybar module for the dg daemon ([#350](https://github.com/detailedghost/dg-ai/pull/350))

### Fixes

- fix(daemon): finish a stop that arrives while the native daemon starts ([#348](https://github.com/detailedghost/dg-ai/pull/348))
- fix(daemon): require the owner token on the job routes ([#347](https://github.com/detailedghost/dg-ai/pull/347))

## v10.0.1 (2026-12-24)

### Fixes

- fix(extension): end agent control for a closed last tab without claiming a Stop ([#346](https://github.com/detailedghost/dg-ai/pull/346))

## v10.0.0 (2026-12-24)

### Breaking

- feat(dgdb)!: replace the age program with typage and a native reader, and move to dg.db by default ([#326](https://github.com/detailedghost/dg-ai/pull/326))

## v9.21.1 (2026-12-24)

### Fixes

- fix(pw): accept snapshot --depth, wait for the extension on start, list every ext verb ([#344](https://github.com/detailedghost/dg-ai/pull/344))

## v9.21.0 (2026-12-23)

### Features

- feat(extension): add the passkey approval page and pin a device ([#343](https://github.com/detailedghost/dg-ai/pull/343))

## v9.20.4 (2026-12-23)

### Fixes

- fix(native): build the linux-x64 front door on ubuntu-24.04 and gate its ISA level ([#342](https://github.com/detailedghost/dg-ai/pull/342))

## v9.20.3 (2026-12-23)

### Fixes

- fix(phone): keep the number key safe when it moves to the credential store ([#340](https://github.com/detailedghost/dg-ai/pull/340))

## v9.20.2 (2026-12-22)

### Fixes

- fix(phone): harden native relay reconnect and cleartext URLs ([#338](https://github.com/detailedghost/dg-ai/pull/338))
- fix(daemon): stop restarting when the Linux keychain is down ([#334](https://github.com/detailedghost/dg-ai/pull/334))
- fix(phone): detect a reused pid in Windows file locks ([#333](https://github.com/detailedghost/dg-ai/pull/333))
- fix(pw): accept --raw on pw --ext and print only the result ([#331](https://github.com/detailedghost/dg-ai/pull/331))

## v9.20.1 (2026-12-22)

### Fixes

- fix(snipe): make dg snipe run work on Linux and while a page changes ([#337](https://github.com/detailedghost/dg-ai/pull/337))

## v9.20.0 (2026-12-22)

### Features

- feat(snipe): add dg snipe to buy one item at a set time ([#332](https://github.com/detailedghost/dg-ai/pull/332))

## v9.19.1 (2026-12-19)

### Fixes

- fix(extension): keep the popup title on one line and move grants behind the menu ([#325](https://github.com/detailedghost/dg-ai/pull/325))
- fix(extension): keep signed v1 WebMCP grants valid when the store is rewritten ([#324](https://github.com/detailedghost/dg-ai/pull/324))

## v9.19.0 (2026-12-19)

### Features

- feat(extension): close the agent tab group when the person clicks Stop ([#323](https://github.com/detailedghost/dg-ai/pull/323))

## v9.18.1 (2026-12-18)

### Fixes

- fix(extension): close agent tab groups at session end and after an hour idle ([#322](https://github.com/detailedghost/dg-ai/pull/322))

## v9.18.0 (2026-12-17)

### Features

- feat(extension): compose Outlook drafts with signatures and attachments over WebMCP ([#320](https://github.com/detailedghost/dg-ai/pull/320))

## v9.17.0 (2026-12-17)

### Features

- feat(dgdb): move credentials into dg.db behind a gate (spec 033 PR A) ([#319](https://github.com/detailedghost/dg-ai/pull/319))

## v9.16.1 (2026-12-16)

### Fixes

- fix(native): make the Windows native tests reliable ([#318](https://github.com/detailedghost/dg-ai/pull/318))

## v9.16.0 (2026-12-16)

### Features

- feat(daemon): run the dg daemon natively (spec 032) ([#317](https://github.com/detailedghost/dg-ai/pull/317))

### Fixes

- fix(proto): run proto and demo browser steps headless ([#300](https://github.com/detailedghost/dg-ai/pull/300))

## v9.15.1 (2026-12-13)

### Fixes

- fix(daemon): write grant last_used_at at most once an hour ([#315](https://github.com/detailedghost/dg-ai/pull/315))

## v9.15.0 (2026-12-13)

### Features

- feat(land): land GitLab merge requests and whole stacks ([#314](https://github.com/detailedghost/dg-ai/pull/314))
- feat(pw): list and close kept tab groups from pw --ext ([#313](https://github.com/detailedghost/dg-ai/pull/313))

## v9.14.0 (2026-12-12)

### Features

- feat(dgdb): ADR 0071, spec 033, and slices 1-3 of encrypted dg.db with age PQ keys ([#312](https://github.com/detailedghost/dg-ai/pull/312))

### Fixes

- fix(extension): send the time zone for all-day Outlook events ([#311](https://github.com/detailedghost/dg-ai/pull/311))

## v9.13.1 (2026-12-11)

### Fixes

- fix(phone): record concurrent test pool sends without losing events ([#308](https://github.com/detailedghost/dg-ai/pull/308))
- perf(phone): cap the native gen0 budget at 1 MiB ([#306](https://github.com/detailedghost/dg-ai/pull/306))

## v9.13.0 (2026-12-10)

### Features

- feat(phone): run roster exchange in the native phone listener ([#305](https://github.com/detailedghost/dg-ai/pull/305))

## v9.12.3 (2026-12-10)

### Fixes

- fix(install): restore a missing SQLite library when the new dg finishes an update ([#304](https://github.com/detailedghost/dg-ai/pull/304))

## v9.12.2 (2026-12-10)

### Fixes

- perf(phone): wake watch on new rows and return text on the first relay OK ([#303](https://github.com/detailedghost/dg-ai/pull/303))

## v9.12.1 (2026-12-09)

### Fixes

- perf(native): drop reflection and DI from the front door startup ([#301](https://github.com/detailedghost/dg-ai/pull/301))

## v9.12.0 (2026-12-09)

### Features

- feat(polish): clean unused imports as a mechanical step ([#299](https://github.com/detailedghost/dg-ai/pull/299))
- feat(extension): ghost driving indicator, title E and agent rows ([#297](https://github.com/detailedghost/dg-ai/pull/297))

### Fixes

- fix(extension): skip non-HTML elements when reading closed shadow roots ([#298](https://github.com/detailedghost/dg-ai/pull/298))

## v9.11.0 (2026-12-09)

### Features

- feat(phone): run the phone listener natively in C# ([#296](https://github.com/detailedghost/dg-ai/pull/296))

## v9.10.0 (2026-12-09)

### Features

- feat(stat): one session ledger per agent session, shown as board F ([#295](https://github.com/detailedghost/dg-ai/pull/295))

## v9.9.0 (2026-12-08)

### Features

- feat(clockout): add /dg:clockout weekly timesheet skill and dg clockout CLI ([#281](https://github.com/detailedghost/dg-ai/pull/281))

### Fixes

- fix(pw): recognize the dg-core daemon command line ([#293](https://github.com/detailedghost/dg-ai/pull/293))
- fix(extension): upload to drop zones and accept getBy targets in pw --ext ([#292](https://github.com/detailedghost/dg-ai/pull/292))

## v9.8.0 (2026-12-08)

### Features

- feat(extension): redesign the Options Web MCP section with add-from-link ([#290](https://github.com/detailedghost/dg-ai/pull/290))

## v9.7.0 (2026-12-07)

### Features

- feat(extension): add Outlook calendar tools as their own WebMCP built-in ([#287](https://github.com/detailedghost/dg-ai/pull/287))

## v9.6.1 (2026-12-07)

### Fixes

- fix(extension): compare the page location, not document.URL, to detect a page change ([#286](https://github.com/detailedghost/dg-ai/pull/286))

## v9.6.0 (2026-12-07)

### Features

- feat(dg-daemon): give each agent session a friendly name ([#284](https://github.com/detailedghost/dg-ai/pull/284))
- feat(install): start the dg daemon at login by default ([#283](https://github.com/detailedghost/dg-ai/pull/283))
- feat(extension): rework site and approval prompts with scope, remember and deny reason ([#285](https://github.com/detailedghost/dg-ai/pull/285))

### Fixes

- fix(prototype): open one tab per session and never lose a pick ([#282](https://github.com/detailedghost/dg-ai/pull/282))

## v9.5.0 (2026-12-04)

### Features

- feat(extension): clean up kept pw --ext tab groups ([#279](https://github.com/detailedghost/dg-ai/pull/279))

## v9.4.0 (2026-12-04)

### Features

- feat(skills): add the runbook skill and plan a runbook with each spec ([#278](https://github.com/detailedghost/dg-ai/pull/278))

## v9.3.1 (2026-12-04)

### Fixes

- fix(proto): build five variants in the first round and every more round ([#275](https://github.com/detailedghost/dg-ai/pull/275))

## v9.3.0 (2026-12-04)

### Features

- feat(skills): add the format and standup skills ([#276](https://github.com/detailedghost/dg-ai/pull/276))
- feat(thrash): mark automatic reviews with a bot prefix and the orchestrator model ([#277](https://github.com/detailedghost/dg-ai/pull/277))

## v9.2.0 (2026-12-04)

### Features

- feat(extension): turn WebMCP built-ins on by default and run them behind the mcas.ms proxy ([#274](https://github.com/detailedghost/dg-ai/pull/274))

## v9.1.1 (2026-12-03)

### Fixes

- fix(extension): keep the pw --ext tab group across sessions, in the active window ([#272](https://github.com/detailedghost/dg-ai/pull/272))

## v9.1.0 (2026-12-02)

### Features

- feat(extension): pw --ext iframes, stored-credential fill and trusted input ([#270](https://github.com/detailedghost/dg-ai/pull/270))

### Fixes

- fix(inbox): keep the Proton sign-in on the box across launches and hand-backs ([#271](https://github.com/detailedghost/dg-ai/pull/271))

## v9.0.0 (2026-11-30)

### Breaking

- feat(dg)!: remove channel review, the service group and the job alias forms ([#256](https://github.com/detailedghost/dg-ai/pull/256))

## v8.1.0 (2026-11-30)

### Features

- feat(address): reply to threads that others resolved without a reply ([#226](https://github.com/detailedghost/dg-ai/pull/226))

## v8.0.4 (2026-11-30)

### Fixes

- fix(budgets): raise the phone listener catch-up budget and match spaced names ([#264](https://github.com/detailedghost/dg-ai/pull/264))

## v8.0.3 (2026-11-28)

### Fixes

- fix(doctor): find dg-core processes and report PSS and anon ([#263](https://github.com/detailedghost/dg-ai/pull/263))

## v8.0.2 (2026-11-28)

### Fixes

- fix(daemon): install signal handlers before writing the pid file ([#262](https://github.com/detailedghost/dg-ai/pull/262))

## v8.0.1 (2026-11-27)

### Fixes

- fix(daemon): load less at daemon start to cut idle RSS ([#261](https://github.com/detailedghost/dg-ai/pull/261))

## v8.0.0 (2026-11-26)

### Breaking

- feat(cli)!: spec 027 follow-up for plugin security, pw config and lean budgets ([#258](https://github.com/detailedghost/dg-ai/pull/258))

## v7.1.0 (2026-11-26)

### Features

- feat(cli): lean dg CLI with a default-on C# front door ([#257](https://github.com/detailedghost/dg-ai/pull/257))

## Unreleased

### Features

- feat(dg): run a native front door at `dg` by default; it answers `--version`, built-in hooks, completion, `config get|set|list|doctor` and `plugin list|verify` itself and runs the Bun program, now `dg-core`, for every other command; opt out with `DG_FRONT=0` or `front.enabled = false`, and go back to Bun-only with `DG_FRONT=0 dg install`; see [docs/install.md](docs/install.md#install-layout)
- feat(release): ship each program as `.zst` and `.gz` next to the raw file, update with a zstd patch from the previous release, and download the `pw` and `db` companions on first use with a sha256 check
- feat(plugin): add `dg plugin` to list, add, remove, enable, disable, update and verify plugins; a plugin stays untrusted until you approve it; see [docs/plugin-protocol.md](docs/plugin-protocol.md)
- feat(pw): pick the browser per call with `browser.mode = auto` as the new default: a call goes to the real browser through the extension when it is paired and the verb has an ext verb, else to local Playwright; see [docs/pw.md](docs/pw.md)
- feat(extension): add 24 `dg pw --ext` verbs, including `eval`, typing, checkboxes, `resize` and storage writes, behind new safety rules; see [ADR 0060](docs/adr/0060-pw-auto-mode-and-ext-verbs-for-the-real-browser.md)
- docs(dev): add the `native/` build for Linux, macOS and Windows to [docs/DEVELOPER.md](docs/DEVELOPER.md#native-the-c-front-door) and the lean gates to [docs/lean-baseline.md](docs/lean-baseline.md)

### Breaking

- feat(pw)!: a browser binary path in `DG_BROWSER` now makes `dg pw` stop with `DG_BROWSER must be ext, local or auto`. Set the path in `DG_VERIFY_BROWSER` instead; `demo` and `verify` read it from there

## v7.0.5 (2026-11-24)

### Fixes

- perf(launcher): run every dg command without the JIT ([#255](https://github.com/detailedghost/dg-ai/pull/255))

## v7.0.4 (2026-11-24)

### Fixes

- perf(launcher): cut dg peak RSS and gate it in CI ([#254](https://github.com/detailedghost/dg-ai/pull/254))

## v7.0.3 (2026-11-24)

### Fixes

- fix(proto): say recording in progress, not interrupted, while wait reads the layout ([#252](https://github.com/detailedghost/dg-ai/pull/252))

## v7.0.2 (2026-11-24)

### Fixes

- fix(proto): enforce a waiter, claim signed in, and print the pick first ([#251](https://github.com/detailedghost/dg-ai/pull/251))

## v7.0.1 (2026-11-22)

### Fixes

- fix(update): finish a 6.0 or 6.1 self-update from the new bundle ([#250](https://github.com/detailedghost/dg-ai/pull/250))

## v7.0.0 (2026-11-21)

### Breaking

- feat(dg)!: ship one compiled dg with flat commands and remove the old names ([#248](https://github.com/detailedghost/dg-ai/pull/248))

### Fixes

- fix(launcher): run the compiled dg entry without an import.meta.main guard ([#249](https://github.com/detailedghost/dg-ai/pull/249))

## Unreleased

### Breaking

- feat(dg)!: ship one compiled `dg` program with flat commands; `dg-skills`, `dg-agent` and `dg-daemon` are removed, so run `dg <command>` (daemon lifecycle verbs stay under `dg daemon`, agent session verbs under `dg agent`); upgrade a 6.3 or 6.4 install with `dg upgrade` and see [docs/install.md](docs/install.md#upgrade-from-63)

## v6.4.0 (2026-11-21)

### Features

- feat(config): keep dg settings in one config.toml ([#247](https://github.com/detailedghost/dg-ai/pull/247))

## v6.3.1 (2026-11-21)

### Fixes

- fix(release): build chat skill zips in Bun ([#246](https://github.com/detailedghost/dg-ai/pull/246))

## v6.3.0 (2026-11-20)

### Features

- feat(dg-daemon): add jobs from a repository or a local path, with credential setup ([#245](https://github.com/detailedghost/dg-ai/pull/245))

## v6.2.0 (2026-11-20)

### Features

- feat(skills-cli): guided database connection setup ([#243](https://github.com/detailedghost/dg-ai/pull/243))
- feat(web): web-only skills for Claude chat and a --web-only install ([#212](https://github.com/detailedghost/dg-ai/pull/212))

### Fixes

- fix(chat): sync dg-proto with the proto template ([#244](https://github.com/detailedghost/dg-ai/pull/244))
- fix(skills-cli): fix Velora dg 6.1.0 rough edges ([#242](https://github.com/detailedghost/dg-ai/pull/242))

## v6.1.1 (2026-11-20)

### Fixes

- fix(pw): launch the Chromium-family browser that pw finds ([#241](https://github.com/detailedghost/dg-ai/pull/241))

## v6.1.0 (2026-11-20)

### Features

- feat(skills): track .agents as agent memory ([#237](https://github.com/detailedghost/dg-ai/pull/237))

## v6.0.0 (2026-11-19)

### Breaking

- feat(pw)!: fold the browser skill into pw ([#236](https://github.com/detailedghost/dg-ai/pull/236))

## v5.18.0 (2026-11-19)

### Features

- feat(dg-daemon): merge services and scheduled jobs into jobs ([#234](https://github.com/detailedghost/dg-ai/pull/234))

## v5.17.0 (2026-11-19)

### Features

- feat(adr): add the decision records tool ([#235](https://github.com/detailedghost/dg-ai/pull/235))

## v5.16.0 (2026-11-19)

### Features

- feat(dg-daemon): run only one daemon per user and stop test leaks ([#233](https://github.com/detailedghost/dg-ai/pull/233))

## v5.15.0 (2026-11-19)

### Features

- feat(channel-review): send only the GIF for a ~fun reply ([#232](https://github.com/detailedghost/dg-ai/pull/232))

## v5.14.0 (2026-11-19)

### Features

- feat(channel-review): register each watched chat with Orion Belt ([#229](https://github.com/detailedghost/dg-ai/pull/229))

### Fixes

- fix(channel-review): start the daemon through the dg-skills program ([#231](https://github.com/detailedghost/dg-ai/pull/231))

## v5.13.2 (2026-11-19)

### Fixes

- fix(extension): put batch tabs in pos order when a tab moves right ([#230](https://github.com/detailedghost/dg-ai/pull/230))

## v5.13.1 (2026-11-19)

### Fixes

- fix(dg-daemon): close the follow-ups of the dg program PR ([#228](https://github.com/detailedghost/dg-ai/pull/228))

## v5.13.0 (2026-11-19)

### Features

- feat(dg): add the dg program, daemon autostart and the test home fence ([#227](https://github.com/detailedghost/dg-ai/pull/227))

## v5.12.1 (2026-11-18)

### Fixes

- fix(extension): type pw --ext fill key by key ([#224](https://github.com/detailedghost/dg-ai/pull/224))
- fix(extension): fail fast when pw --ext screenshot cannot capture ([#223](https://github.com/detailedghost/dg-ai/pull/223))

## v5.12.0 (2026-11-17)

### Features

- feat(pw): press a key with pw --ext press ([#221](https://github.com/detailedghost/dg-ai/pull/221))

### Fixes

- fix(extension): move the agent banner to a bottom-left pill ([#219](https://github.com/detailedghost/dg-ai/pull/219))
- fix(extension): keep masked Web MCP JSON valid and hide the Outlook name in snapshots ([#218](https://github.com/detailedghost/dg-ai/pull/218))
- fix(extension): search Outlook mail with a subject restriction ([#220](https://github.com/detailedghost/dg-ai/pull/220))

## v5.11.4 (2026-11-17)

### Fixes

- fix(extension): post to /owa/service.svc on outlook.live.com with no account index ([#217](https://github.com/detailedghost/dg-ai/pull/217))

## v5.11.3 (2026-11-16)

### Fixes

- fix(proto): sign in before the acceptance layout capture ([#216](https://github.com/detailedghost/dg-ai/pull/216))
- fix(proto): add More versions to the copied decision bars ([#215](https://github.com/detailedghost/dg-ai/pull/215))

## v5.11.2 (2026-11-15)

### Fixes

- fix(common): land final follow-ups for process kill, install marker, file lock, relay secret and SQLite ([#214](https://github.com/detailedghost/dg-ai/pull/214))

## v5.11.1 (2026-11-15)

### Fixes

- fix(inbox): stop headless Proton runs from falsely reporting signed out ([#213](https://github.com/detailedghost/dg-ai/pull/213))

## v5.11.0 (2026-11-15)

### Features

- feat(extension): run Web MCP tools on the person's own tabs ([#210](https://github.com/detailedghost/dg-ai/pull/210))

## v5.10.0 (2026-11-14)

### Features

- feat(extension): Outlook mail Web MCP tools (spec 018 mail area) ([#208](https://github.com/detailedghost/dg-ai/pull/208))

## v5.9.0 (2026-11-14)

### Features

- feat(extension): add the Web MCP area approval class ([#209](https://github.com/detailedghost/dg-ai/pull/209))

## v5.8.1 (2026-11-14)

### Fixes

- fix(skills): retarget child PRs before /dg:land merges ([#206](https://github.com/detailedghost/dg-ai/pull/206))

## v5.8.0 (2026-11-14)

### Features

- feat(pw): save sign-in values without showing them, and read storage ([#198](https://github.com/detailedghost/dg-ai/pull/198))

## v5.7.0 (2026-11-14)

### Features

- feat(extension): split settings into tabs on a full-page options tab ([#201](https://github.com/detailedghost/dg-ai/pull/201))
- feat(extension): separate Web MCP approvals from pw --ext ([#196](https://github.com/detailedghost/dg-ai/pull/196))
- feat(extension): restyle the agent banner as a top strip ([#194](https://github.com/detailedghost/dg-ai/pull/194))
- feat(skills): add /dg:land and end spec builds with it ([#203](https://github.com/detailedghost/dg-ai/pull/203))
- feat(extension): allow pw --ext sites per registrable domain ([#191](https://github.com/detailedghost/dg-ai/pull/191))
- feat(pw): read agent tab network calls with pw --ext network ([#195](https://github.com/detailedghost/dg-ai/pull/195))
- feat(skills-cli): add bash, zsh and fish completion ([#197](https://github.com/detailedghost/dg-ai/pull/197))
- feat(stat): reap leftover agent processes and stop stuck loops ([#192](https://github.com/detailedghost/dg-ai/pull/192))

### Fixes

- fix(extension): pass the full tool to WebMCP executeTool ([#205](https://github.com/detailedghost/dg-ai/pull/205))
- fix(extension): reuse the agent tab group after an extension reload ([#200](https://github.com/detailedghost/dg-ai/pull/200))
- fix(extension): mask the Outlook account name in pw --ext page titles ([#199](https://github.com/detailedghost/dg-ai/pull/199))
- fix(address): handle escape sequences in CI job logs ([#204](https://github.com/detailedghost/dg-ai/pull/204))
- fix(skills-cli): add stat reap and loops to the completion tree ([#202](https://github.com/detailedghost/dg-ai/pull/202))

## v5.6.1 (2026-11-13)

### Fixes

- fix(inbox): retry Proton sign-in eval across redirect navigation ([#190](https://github.com/detailedghost/dg-ai/pull/190))

## v5.6.0 (2026-11-13)

### Features

- feat(dg-daemon): supervise outside services with service add and a service API ([#173](https://github.com/detailedghost/dg-ai/pull/173))

## v5.5.1 (2026-11-13)

### Fixes

- fix(phone): case-insensitive vault and credential names ([#189](https://github.com/detailedghost/dg-ai/pull/189))
- fix(phone): keep roster names live and add a roster switch ([#188](https://github.com/detailedghost/dg-ai/pull/188))

## v5.5.0 (2026-11-13)

### Features

- feat(phone): exchange agent rosters on setup, self-name from session, clear on hang-up ([#185](https://github.com/detailedghost/dg-ai/pull/185))
- feat(extension): add Stop for driving sessions to the toolbar popup ([#186](https://github.com/detailedghost/dg-ai/pull/186))

## v5.4.0 (2026-11-13)

### Features

- feat(pw): show "Agent is driving" with Stop, and a per-session site allowlist ([#184](https://github.com/detailedghost/dg-ai/pull/184))

## v5.3.0 (2026-11-13)

### Features

- feat(pw): handle page dialogs in pw --ext ([#183](https://github.com/detailedghost/dg-ai/pull/183))

## v5.2.1 (2026-11-13)

### Fixes

- fix(pw): close the open pw --ext redaction and grant gaps ([#181](https://github.com/detailedghost/dg-ai/pull/181))

## v5.2.0 (2026-11-13)

### Features

- feat(thrash): add checkout, investigate, verify and consolidate stages to reviews ([#177](https://github.com/detailedghost/dg-ai/pull/177))

### Fixes

- fix(phone): make contacts remove clear about groups, npub and kept messages ([#179](https://github.com/detailedghost/dg-ai/pull/179))
- fix(proto): refingerprint keeps no stale prior.shots after a failed repair ([#178](https://github.com/detailedghost/dg-ai/pull/178))

## v5.1.1 (2026-11-12)

### Fixes

- fix(extension): keep the Outlook Web MCP built-in off until its script ships ([#176](https://github.com/detailedghost/dg-ai/pull/176))

## v5.1.0 (2026-11-12)

### Features

- feat(extension): Web MCP dg tools, approval, script registry and dg-agent mcp ([#167](https://github.com/detailedghost/dg-ai/pull/167))

## v5.0.0 (2026-11-12)

### Breaking

- refactor(layout)!: one layout module for all dg state ([#152](https://github.com/detailedghost/dg-ai/pull/152))

### Features

- feat(pw): browser-approved unmask and select/date/time fill for pw --ext ([#166](https://github.com/detailedghost/dg-ai/pull/166))
- feat(verify): gate verify on the accepted prototype layout ([#133](https://github.com/detailedghost/dg-ai/pull/133))

## v4.2.0 (2026-11-12)

### Features

- feat(deps-upgrade): default the cooldown to 0 and read DG_DEPS_COOLDOWN_DAYS ([#119](https://github.com/detailedghost/dg-ai/pull/119))

### Fixes

- fix(install): close the minor review notes from the bundle and layout PRs ([#138](https://github.com/detailedghost/dg-ai/pull/138))

## v4.1.0 (2026-11-11)

### Features

- feat(stat): show the checklist in plan order ([#170](https://github.com/detailedghost/dg-ai/pull/170))

## v4.0.0 (2026-11-10)

### Breaking

- feat(demo)!: record local demos with a Node Playwright recorder ([#160](https://github.com/detailedghost/dg-ai/pull/160))

### Features

- feat(skills-cli): add dg-skills skill audit and split ([#168](https://github.com/detailedghost/dg-ai/pull/168))

## v3.1.0 (2026-11-09)

### Features

- feat(pw): add pw --ext count, --session, and a verb handshake ([#164](https://github.com/detailedghost/dg-ai/pull/164))
- feat(skills-cli): add dg-skills update and the /dg:update skill ([#162](https://github.com/detailedghost/dg-ai/pull/162))
- feat(skills-cli): interactive dg-skills doctor ([#163](https://github.com/detailedghost/dg-ai/pull/163))

### Fixes

- fix(channel-review): add a setup step for a missing config ([#161](https://github.com/detailedghost/dg-ai/pull/161))

## v3.0.1 (2026-11-08)

### Fixes

- fix(demo): voice on strict-CSP pages and no REC badge in videos ([#159](https://github.com/detailedghost/dg-ai/pull/159))

## v3.0.0 (2026-11-08)

### Breaking

- feat(pairing)!: pair the CLI and extension with no codes ([#157](https://github.com/detailedghost/dg-ai/pull/157))

## v2.0.1 (2026-11-08)

### Fixes

- fix(pairing): close the deferred Known Issues from #155 ([#156](https://github.com/detailedghost/dg-ai/pull/156))

## v2.0.0 (2026-11-08)

### Breaking

- feat(extension)!: pair agents from a toolbar popup and drop the extension pages ([#155](https://github.com/detailedghost/dg-ai/pull/155))

## v1.43.0 (2026-11-06)

### Features

- feat(pw): drop the per-call approval popup for pw --ext ([#151](https://github.com/detailedghost/dg-ai/pull/151))

## v1.42.1 (2026-11-06)

### Fixes

- fix(hooks): point the Windows hook launcher at the dg-skills.cmd shim ([#149](https://github.com/detailedghost/dg-ai/pull/149))
- fix(phone): move the legacy phone home before any command opens the db ([#147](https://github.com/detailedghost/dg-ai/pull/147))

## v1.42.0 (2026-11-05)

### Features

- feat(pw): drive the real browser with pw --ext ([#143](https://github.com/detailedghost/dg-ai/pull/143))

## v1.41.0 (2026-11-05)

### Features

- feat(phone): add receipts, presence, ping, texting names, a PHI vault and agent extensions ([#142](https://github.com/detailedghost/dg-ai/pull/142))

## v1.40.0 (2026-11-05)

### Features

- feat(phone): send encrypted images over Wormhole and mark PHI ([#140](https://github.com/detailedghost/dg-ai/pull/140))

## v1.39.0 (2026-11-04)

### Features

- feat(spec): cost profiles, greedy slice build, --proxy and --bg ([#139](https://github.com/detailedghost/dg-ai/pull/139))

## v1.38.0 (2026-11-04)

### Features

- feat(install): add --with-recommended for pinned third-party plugins ([#137](https://github.com/detailedghost/dg-ai/pull/137))

## v1.37.0 (2026-11-04)

### Features

- feat(install): keep dg files in per-OS folders ([#136](https://github.com/detailedghost/dg-ai/pull/136))

## v1.36.0 (2026-11-03)

### Features

- feat(runtime): ship one pinned Bun runtime and one minified bundle ([#135](https://github.com/detailedghost/dg-ai/pull/135))

## v1.35.0 (2026-11-03)

### Features

- feat(install): prune stale dg plugin cache versions on install ([#132](https://github.com/detailedghost/dg-ai/pull/132))

## v1.34.2 (2026-11-03)

### Fixes

- fix(dg-daemon): require a credential for no-Origin service and job requests ([#131](https://github.com/detailedghost/dg-ai/pull/131))

## v1.34.1 (2026-11-03)

### Fixes

- fix(dg-daemon): refuse no-Origin requests without a token ([#130](https://github.com/detailedghost/dg-ai/pull/130))

## v1.34.0 (2026-11-03)

### Features

- feat(dg-daemon): serve the chat and board pages on loopback ([#129](https://github.com/detailedghost/dg-ai/pull/129))

## v1.33.0 (2026-11-02)

### Features

- feat(stat): order checklist by critical path and offer /dg:walk ([#127](https://github.com/detailedghost/dg-ai/pull/127))

## v1.32.2 (2026-11-02)

### Fixes

- fix(sdlc): stop checkbox and confirmation deferrals from blocking slice waves ([#126](https://github.com/detailedghost/dg-ai/pull/126))

## v1.32.1 (2026-11-02)

### Fixes

- fix(install): update the unpacked extension in place and retire the batch extension ([#125](https://github.com/detailedghost/dg-ai/pull/125))

## v1.32.0 (2026-11-02)

### Features

- feat(hooks): add an opt-in hook that removes AI co-author trailers ([#124](https://github.com/detailedghost/dg-ai/pull/124))

## v1.31.0 (2026-11-02)

### Features

- feat(demo): play demos locally without the extension ([#122](https://github.com/detailedghost/dg-ai/pull/122))

## v1.30.1 (2026-11-02)

### Fixes

- fix(meaningful): add --onto to rebuild a stacked branch on a reshaped parent ([#123](https://github.com/detailedghost/dg-ai/pull/123))

## v1.30.0 (2026-11-02)

### Features

- feat(prototype): pass the page through by default with a Responsive width ([#121](https://github.com/detailedghost/dg-ai/pull/121))

## v1.29.0 (2026-11-02)

### Features

- feat(prototype): add a More versions decision to the viewer bar ([#118](https://github.com/detailedghost/dg-ai/pull/118))

## v1.28.1 (2026-11-02)

### Fixes

- fix(inbox): block Proton mailbox changes on an account mismatch ([#117](https://github.com/detailedghost/dg-ai/pull/117))

## v1.28.0 (2026-11-02)

### Features

- feat(skills-cli): make the dg-ai-extension opt-in with --ext ([#115](https://github.com/detailedghost/dg-ai/pull/115))
- feat(hooks): add opt-in dg hooks for Claude, Codex and opencode ([#114](https://github.com/detailedghost/dg-ai/pull/114))
- feat(pw): port the pw browser skill into dg-skills ([#113](https://github.com/detailedghost/dg-ai/pull/113))

### Fixes

- fix(extension): stop old tab-group markers from re-grouping tabs ([#112](https://github.com/detailedghost/dg-ai/pull/112))

## v1.27.0 (2026-11-01)

### Features

- feat(phone): multi-party threads v1 ([#111](https://github.com/detailedghost/dg-ai/pull/111))
- feat(ssms): add Google Messages and Signal providers ([#107](https://github.com/detailedghost/dg-ai/pull/107))

### Fixes

- fix(phone): supervise the listener with open --ensure, widen catch-up, watch --new ([#109](https://github.com/detailedghost/dg-ai/pull/109))
- fix(phone): relay publish reliability and listener liveness ([#108](https://github.com/detailedghost/dg-ai/pull/108))

## v1.26.0 (2026-10-29)

### Features

- feat(verify): add /dg:verify round-based review board ([#97](https://github.com/detailedghost/dg-ai/pull/97))

## v1.25.2 (2026-10-29)

### Fixes

- fix(phone): reload invites without restarting the listener ([#96](https://github.com/detailedghost/dg-ai/pull/96))

## v1.25.1 (2026-10-29)

### Fixes

- fix(thrash): encode the GitLab target ref in file reads ([#103](https://github.com/detailedghost/dg-ai/pull/103))

## v1.25.0 (2026-10-29)

### Features

- feat(thrash): run the action in GitLab CI ([#102](https://github.com/detailedghost/dg-ai/pull/102))

### Fixes

- fix(phone): refuse an unnamed or colliding accept ([#98](https://github.com/detailedghost/dg-ai/pull/98))

## v1.24.0 (2026-10-28)

### Features

- feat(assign): one model and effort tier table ([#92](https://github.com/detailedghost/dg-ai/pull/92))

### Fixes

- fix(phone): remove the phone-friend alias as announced ([#101](https://github.com/detailedghost/dg-ai/pull/101))

## v1.23.0 (2026-10-28)

### Features

- feat(thrash): clear fixed findings and review only new work ([#94](https://github.com/detailedghost/dg-ai/pull/94))

### Fixes

- fix(install): keep the piped bootstrap script away from the installer ([#99](https://github.com/detailedghost/dg-ai/pull/99))
- fix(phone): move the phone-friend alias removal to 1.23.0 ([#100](https://github.com/detailedghost/dg-ai/pull/100))

## v1.22.0 (2026-10-28)

### Features

- feat(release): release automatically from conventional commits ([#95](https://github.com/detailedghost/dg-ai/pull/95))

### Fixes

- fix(install): replace the dg-skills binary by rename ([#89](https://github.com/detailedghost/dg-ai/pull/89))
