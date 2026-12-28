---
feature: "DeeGee taskbar ghost (dg tray)"
feature_snake_case: taskbar_ghost
date: "2026-12-26"
version: "1.0"
status: draft
current_slice: 0
pr_strategy: single
slices:
  - id: 1
    name: "config-tray-section"
    depends_on: []
    files: ["native/src/Dg.Core/Config/**", "native/src/Dg.Config/**", "native/tests/Dg.Core.Tests/Config/**", "native/tests/Dg.Config.Tests/**", "pkg/common/src/node/dg-toml.ts", "pkg/common/__tests__/dg-toml.spec.ts", "pkg/skills-cli/src/config/cli.ts", "pkg/skills-cli/__tests__/config-command.spec.ts", "pkg/skills-test/__tests__/config-docs.spec.ts", "docs/config.md"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: low
      effort: low
  - id: 2
    name: "spikes"
    depends_on: []
    files: ["native/spikes/**", "native/src/Dg.Cli/**", "native/Dg.slnx", "native/Directory.Packages.props", "scripts/native-ram-budget.ts", "scripts/tray-glyphs.ts"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      effort: xhigh
      qa:
        - dg:qa-perf
  - id: 3
    name: "tray-core"
    depends_on: [1, 2]
    files: ["native/src/Dg.Tray/Dg.Tray.csproj", "native/src/Dg.Tray/*.cs", "native/src/Dg.Tray/Model/**", "native/src/Dg.Cli/TrayWiring.cs", "native/src/Dg.Cli/CompositionRoot.cs", "native/src/Dg.Cli/Dg.Cli.csproj", "native/Dg.slnx", "native/src/Dg.Core/Daemon/OwnerToken.cs", "native/src/Dg.Daemon/Wire/CliWire.cs", "native/src/Dg.Routing/**", "native/src/Dg.Completion/**", "native/tests/Dg.Tray.Tests/Dg.Tray.Tests.csproj", "native/tests/Dg.Tray.Tests/*.cs", "native/tests/Dg.Tray.Tests/Model/**", "native/tests/Dg.Tray.Tests/fixtures/**", "native/tests/Dg.Daemon.Tests/Services/**", "native/tests/Dg.Routing.Tests/**", "native/tests/Dg.Completion.Tests/**", "native/tests/Dg.Parity.Tests/**", "pkg/dg/src/**", "pkg/dg/__tests__/**", "pkg/common/data/**", "scripts/native-routes.ts", "scripts/native-completion.ts", "native/budgets/**", ".agents/prototype/**", "docs/adr/**", ".agents/decisions/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa:
        - dg:security
  - id: 4
    name: "render"
    depends_on: [3]
    files: ["native/src/Dg.Tray/Render/**", "native/src/Dg.Tray/Model/**", "native/src/Dg.Tray/Host/Pixmap.cs", "native/src/Dg.Tray/Dg.Tray.csproj", "native/tests/Dg.Tray.Tests/Render/**", "native/tests/Dg.Tray.Tests/Model/**", "native/tests/Dg.Tray.Tests/Shared/**", "native/tests/Dg.Tray.Tests/refs/**", "native/tests/Dg.Tray.Tests/golden/**", "native/tests/Dg.Tray.Tests/Dg.Tray.Tests.csproj", "scripts/tray-ghost-refs.ts", "scripts/tray-glyphs.ts", "THIRD_PARTY_NOTICES.md", "native/budgets/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
    prototype:
      path: prototype/slice_4_ACCEPTED.md
      variant: A
      accepted: prototype/slice_4_ACCEPTED.md
      record: prototype/slice_4_accepted.json
  - id: 5
    name: "linux-icon-menu"
    depends_on: [4]
    files: ["native/src/Dg.Tray/Host/**", "native/src/Dg.Tray/Linux/Sni/**", "native/src/Dg.Tray/Linux/Native/**", "native/src/Dg.Tray/Linux/Desktop/**", "native/src/Dg.Tray/Linux/*.cs", "native/src/Dg.Tray/*.cs", "native/src/Dg.Tray/Dg.Tray.csproj", "native/src/Dg.Core/Files/**", "native/src/Dg.Daemon/Services/**", "native/src/Dg.Daemon/Jobs/JobInterpreter.cs", "native/Directory.Packages.props", "THIRD_PARTY_NOTICES.md", "native/tests/Dg.Tray.Tests/Host/**", "native/tests/Dg.Tray.Tests/Linux/**", "native/tests/Dg.Tray.Tests/*.cs", "native/tests/Dg.Tray.Tests/Dg.Tray.Tests.csproj", "native/tests/Dg.Core.Tests/Files/**", "native/tests/Dg.Daemon.Tests/Services/**", "native/budgets/**", "scripts/native-ram-budget.ts", ".github/workflows/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      effort: xhigh
      qa:
        - dg:qa-perf
    prototype:
      path: prototype/slice_5_ACCEPTED.md
      variant: E
      accepted: prototype/slice_5_ACCEPTED.md
      record: prototype/slice_5_accepted.json
  - id: 6
    name: "linux-panel"
    depends_on: [5]
    files: ["native/src/Dg.Tray/Linux/Wayland/**", "native/src/Dg.Tray/Linux/Native/**", "native/src/Dg.Tray/Linux/Sni/**", "native/src/Dg.Tray/Linux/*.cs", "native/src/Dg.Tray/Host/**", "native/src/Dg.Tray/*.cs", "native/tests/Dg.Tray.Tests/Linux/**", "native/tests/Dg.Tray.Tests/Host/**", "native/tests/Dg.Tray.Tests/*.cs", "native/budgets/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      effort: xhigh
  - id: 7
    name: "settings-api"
    depends_on: [6]
    files: ["native/src/Dg.Daemon/**", "native/tests/Dg.Daemon.Tests/**", "native/src/Dg.Core/Config/**", "native/src/Dg.Config/**", "native/tests/Dg.Core.Tests/Config/**", "native/tests/Dg.Config.Tests/**", "native/src/Dg.Tray/*.cs", "native/tests/Dg.Tray.Tests/*.cs", "native/src/Dg.Cli/TrayWiring.cs", "native/src/Dg.Cli/CompositionRoot.cs", "native/src/Dg.Completion/**", "native/tests/Dg.Completion.Tests/**", "pkg/dg/src/**", "pkg/dg/__tests__/**", "pkg/common/data/**", "pkg/skills-cli/src/config/cli.ts", "pkg/skills-cli/__tests__/config-command.spec.ts", "pkg/skills-test/__tests__/config-docs.spec.ts", "docs/config.md", "native/budgets/**"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      qa:
        - dg:security
  - id: 8
    name: "page-install-docs"
    depends_on: [7]
    files: ["pkg/pages/**", "pkg/dg-daemon/src/server/page-assets.ts", "pkg/dg-daemon/__tests__/build-pages-shim.ts", "native/src/Dg.Daemon/Dg.Daemon.csproj", "native/src/Dg.Daemon/Pages/**", "native/src/Dg.Daemon/Http/HttpRoutes.cs", "native/tests/Dg.Daemon.Tests/Pages/**", "native/tests/Dg.Daemon.Tests/Http/**", "native/budgets/**", "pkg/skills-cli/src/install/**", "pkg/skills-cli/src/commands/install.ts", "pkg/skills-cli/src/update/run.ts", "pkg/skills-cli/__tests__/tray-autostart.spec.ts", "pkg/skills-cli/__tests__/install*.spec.ts", "pkg/skills-cli/__tests__/update*.spec.ts", "pkg/skills-cli/__tests__/daemon-autostart.spec.ts", "pkg/skills-cli/__tests__/agent-only-install.spec.ts", "pkg/skills-cli/__tests__/bootstrap-*.spec.ts", "pkg/skills-test/__tests__/bootstrap-*.spec.ts", "pkg/skills-cli/src/completion/tree.json", "pkg/skills-cli/bootstrap.sh", "pkg/skills-cli/bootstrap.ps1", "docs/tray.md", "docs/install.md", "docs/AGENT-INSTALL.md", "docs/DEVELOPER.md", "docs/jobs-and-services.md", "docs/runbooks/taskbar-ghost.md", "docs/runbooks/INDEX.md", "docs/adr/**", ".agents/decisions/**", "README.md", "pkg/skills-test/__tests__/tray-docs.spec.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: medium
      qa:
        - dg:security
execution:
  profile: balance
---

# DeeGee taskbar ghost (dg tray)

## Purpose
The taskbar ghost is a small program inside `dg` (`dg tray`) that shows the DeeGee ghost in the taskbar. The picture of the ghost tells the person if DeeGee is off, on, running jobs or in a problem. A click opens a drop-down that starts, stops and restarts DeeGee and its jobs, shows a job log, and opens the board and a new settings page. This bundle delivers the ghost for Linux in two releases: a small release that only teaches `dg` the `[tray]` config section, then the Linux release. Windows and macOS follow in two later bundles.

## Scope
### Included
- Release order: (1) the gap release, which only teaches both runtimes the `[tray]` section; (2) the Linux release; (3) the Windows release; (4) the macOS release. This bundle plans releases 1 and 2. Releases 3 and 4 are the follow-up bundles `taskbar_ghost_windows` and `taskbar_ghost_macos`, outlined in `## Follow-up Bundles`
- The program is `dg tray`, inside the one `dg` binary and native only. A new project `native/src/Dg.Tray` references only `Dg.Core`. The Bun `dg` answers `dg tray` with an error and exit code 1
- Gap release: both config validators accept `[tray]` with the two keys `style` (`dg` or `system`, default `dg`) and `motion` (`full` or `still`, default `full`), and `dg config get` reads both. No command of the gap release writes `[tray]`: `dg config set` refuses both keys there. The Linux release is the first release that can write them
- One spike wave runs before any product slice of the Linux release, in three parts: binary size, memory and CPU cost of the moving icon; the Wayland panel (position, close on a click outside, keyboard focus); and the type specimen (glyph data size and text sharpness). Each part has stop rules and writes its results to `## Spike Results`
- Size rule 1 (come back to the person): the tray total is more than 800000 bytes raw or more than 300000 bytes zstd on linux-x64. The tray total is the sum of the delta of each pull request of this bundle; a delta is the size at the pull request HEAD minus the size at its merge base with `origin/master`, both built in the same environment
- Size rule 2 (hard ceiling): `dg` for linux-x64 is never larger than 18000000 bytes raw or 6800000 bytes zstd. No `Budget-Increase:` line passes this ceiling
- Memory rule: the idle taskbar ghost (panel closed, one job running) has a peak RSS of at most 20000000 bytes on linux-x64. The person was told 15 to 20 MB; a higher number goes back to the person
- CPU budget of the ghost, as a 5-minute average on the reference desktop (Hyprland with waybar), in percent of one core: state off or a still picture: tray at most 0.1; state on: tray at most 0.3, and bar plus compositor at most 0.5 more than with a still icon; jobs running: tray at most 0.5, and bar plus compositor at most 1.0 more than with a still icon. The budget of a state is the same at half speed
- CPU ladder (a main-loop decision): the spike measures, and fixes the icon size and the two rates in this order: a smaller icon picture (64, then 48, then 32 pixels); then half speed (4 swaps each second while jobs run, 2 when DeeGee is on); then a still picture for a state that is still over the budget. The work stops for the person only when a still picture is over the budget. At run time the ghost guards only its own CPU use: when that is over its budget for 5 minutes, the ghost is still until it starts again
- Ghost pictures, from the approved prototype `ghost-animations` round 2 variant E (`.agents/prototype/anim-2.ts`): jobs running = swimming tail, 8 frames at 8 each second, in a loop; on = looks left and right with a blink, 8 frames at 4 each second, in a loop; off = gray, asleep, still; problem = see-through red ghost with a scared face, 10 frames at 10 each second, one time, then it holds the last frame. These are the full rates; the CPU ladder can lower the rates of the two loops. Each change is a picture swap, so the same frames work on Linux, Windows and macOS
- Still ghost: each state shows its rest frame, and no picture swap occurs while the state stays the same, when one of these is true: the key `tray.motion` is `still` (the switch `Keep the ghost still` on the settings page); the desktop reports that the person wants less motion (the key `reduced-motion` of the settings portal, on a desktop that has it); the CPU guard fired. The rest frames are: swim frame 1, the look-left frame, the asleep frame and the red hold frame
- Light and dark: the drawn panel has the dark and the light colors of the approved prototype and follows the color scheme that the desktop reports (dark when the desktop reports nothing). On a light scheme the problem ghost uses the darker lines of the prototype. The icon uses the same reading of the scheme as the panel
- HiDPI: the panel renders at the integer scales 1, 2 and 3 from one layout. The host rounds a fractional scale up. The icon picture is 64 pixels unless the CPU ladder selected a smaller size
- Linux icon: a StatusNotifierItem on the session bus. It works with each bar that hosts such items (waybar tray, KDE Plasma, swaybar, Xfce, LXQt, GNOME with the AppIndicator extension). The status is never `Passive`
- Linux drop-down, two styles: the DeeGee panel (default, `tray.style = dg`) drawn by `dg` on a layer-shell surface, and the system style (`tray.style = system`) as a DBusMenu that the bar draws. The system style is also the fallback: `dg` uses it where it cannot show its own panel (no layer-shell, an X11 session, GNOME), whatever the setting says
- DeeGee panel, from the approved prototype `ghost-menu` round 2 variant A (`.agents/prototype/menu-2.ts`) with its one tweak: a header with the ghost, the name `DeeGee` and its state; start, stop and restart as three icons on the DeeGee line and on each job line; icons that do not apply are dim; a click on a job name shows its last log lines; the footer has `Open board` and `Settings`
- Keyboard use in the panel: Tab and Shift+Tab move through the controls that are not dim, the arrow keys move between lines, Enter and Space press the control, Escape closes the confirm step or the panel. The focus mark is the 3-pixel outline of the prototype
- Stop and Restart of DeeGee ask first. The text says `Running jobs stop and agent sessions end.` It does not say that DG Phone stops. When DeeGee does not answer, Stop and Restart force it after a confirm that says `DeeGee does not answer. This kills DeeGee and each running job now.` While a regular stop runs (it can take more than 4 minutes), the ghost and the menu show `stopping` and never offer a forced stop (a main-loop decision). The confirm step protects against a wrong click; it is not a security control
- `Open board` works while one agent session or more is live. With no live session it is dim and shows the reason `no agent session`
- `Settings` opens a new page that the native daemon serves at `/settings`, through a link that the owner token mints with no agent session. The link opens the page one time within 60 seconds, and the open page works for 10 minutes. The page writes only four fixed settings: the menu style, the still ghost, the taskbar ghost at login, and DeeGee at login
- The settings page has a section `Browser automation`. In this bundle it shows `pw.mode` and `pw.phi_sites` as read-only rows and has no control. The PHI `always allow` choice can only be turned on in the dg extension popup; that work belongs to the PHI spec
- Login start: the ghost has its own login unit `dg-tray`, tied to the graphical session of systemd, with the commands `dg tray autostart install`, `remove` and `status`. Where `graphical-session.target` is not active, `install` refuses with a clear next step, and there is no second mechanism (a main-loop decision). The daemon login switch on the settings page turns the daemon unit off and on, on systemd only; it never stops the running daemon, and `dg update` keeps the choice
- Default: a new desktop install turns the ghost on at login. An update, a second run of `dg install`, an install with no desktop and an install on WSL do not turn it on (WSL is a main-loop decision). The off switch is on the settings page, and `dg install --no-tray` skips it
- One running copy for each person: a second `dg tray` prints the pid of the first copy and exits with code 0
- The ghost stays alive when the daemon stops or restarts, when the bar restarts, and when `dg update` installs a newer version: it then starts the new program in its own place
- The menu holds no approval of any kind. Its full action list is fixed: start, stop and restart of DeeGee and of a job, view log, open board, open settings. A test proves that no other request leaves the tray
- Tests use no real private data: job names are invented (`nightly-backup`, `mail-sync`, `report-build`, `feed-watch`), each test has its own temporary state folder and its own owner token, D-Bus tests use a private bus, and Wayland tests use a fake compositor on a socket pair. No test and no spike reads the real owner token or calls the real daemon
- Docs: a new `docs/tray.md`, updates to `docs/config.md`, `docs/install.md` and `docs/AGENT-INSTALL.md`, and one ADR pair (`docs/adr` and `.agents/decisions`) that records the native-only command, the new project, the `[tray]` gap, the size cap and the settings link that needs no agent session. There is no uninstall command: the docs tell a person to run `dg tray autostart remove` before dg is removed (a main-loop decision)
- Runbook: new `docs/runbooks/taskbar-ghost.md` — a new config section, a new login unit, a new settings page and new failure modes (no tray host, a desktop with no active `graphical-session.target`, an older dg that stops on `[tray]`, a forced stop of a silent daemon). The last slice writes it, and the docs step checks it
### Excluded
- The Windows host and the macOS host. Each is a follow-up bundle with its own real-machine test list (`## Follow-up Bundles`). In the Linux release, `dg tray` on Windows and macOS prints that the ghost is not built for that system and exits with code 3
- A drawn panel on X11 and on GNOME. Those desktops get the system style in the Linux release (`## Assumptions`, A-1)
- DG Phone on demand. The phone listener stays as it is, and no text of the tray says that DG Phone stops
- The PHI `always allow` switch, the shared-login question and every other PHI control. The settings page only reserves the section
- Approvals of any kind (Overwatch approve and reject, plugin approval, unmask, PHI allowance, site and Web MCP grants), secrets, `job add`, `job enable`, the send switches and `dg daemon origin clear`. They never go into the menu or the settings page
- A new daemon route for the menu, a push channel, and a socket that the tray holds open. The tray polls
- A web view, a UI kit and a second program file. They were rejected in the architecture pass
- Screen-reader support in the drawn panel. The system style is the accessible path
- The fractional-scale protocol, text shaping, and characters outside Latin-1 in the drawn panel: such a character shows as a `missing` box there, and the icon tooltip and the system menu show the full text
- A third key in `[tray]`. The gap release fixes the key list at `style` and `motion`
- Start, stop, enable and disable of a scheduled job from the menu. A scheduled job shows its state and its log only
- Scrolling in the panel and tooltips drawn by `dg`. The panel shows at most 12 jobs and a `+N more` line
- A message channel between two tray copies, a `Quit` line in the menu, and a `dg doctor tray` check
- A settings page from the Bun daemon. With `daemon.native = false` the `Settings` line is dim with the reason `needs the native daemon`
- WSL: a Windows taskbar cannot see a daemon inside WSL. `dg tray autostart install` refuses there, and an install does not turn the ghost on
- The bar script of the branch `feature/bar_module`. It lands as its own pull request with its doc renamed to `docs/bar-module.md`, and a later change can switch it to `dg tray state --json`
- A second login mechanism (an XDG autostart file) for a desktop that does not start `graphical-session.target`
- An uninstall command, and a report of a tray unit that was left behind
- The login switches for launchd and for the Windows task. The settings page shows them as not available there, and their bundles add them
- The icon as a named picture file, a second watcher name (`org.freedesktop.StatusNotifierWatcher`), a second source for the desktop preferences, and touch, scroll and a second seat in the drawn panel

### Slice 1 — config-tray-section

#### Engineering
- [x] This slice is pull request 1 and the whole gap release. Read `## PR Plan` before the first change
- [x] The key list of `[tray]` is `style` and `motion`. This release freezes that list: a key that comes later makes an older dg stop on the config file again
- [x] Add the section `tray` with the two keys `style` and `motion` to the Bun schema in `pkg/common/src/node/dg-toml.ts`: the member `tray` of the `DgToml` type, the defaults `dg` for `tray.style` and `full` for `tray.motion` in `DG_TOML_DEFAULTS`, the name `tray` in `DG_TOML_SECTIONS` directly after `pw`, an `onlyKeys` call for `tray` with the list `style`, `motion`, and the two values in the object that `validateDgToml` returns
- [x] The value of `tray.style` is one of the two strings `dg` and `system`. Model the check on `pw.mode` (`pwMode` in the Bun file, `ParsePwMode` in `DgTomlValidator.cs`), with the words `dg or system` in the error
- [x] The value of `tray.motion` is one of the two strings `full` and `still`, with the same check and the words `full or still` in the error
- [x] Add the same to the native schema in `native/src/Dg.Core/Config`: `tray` in `Sections` directly after `pw`; an `OnlyKeys` call for `tray` with `style` and `motion`; the enums `TrayStyle` (`Dg`, `System`) and `TrayMotion` (`Full`, `Still`), each with a `Wire()` method, as `PwModes` has; the members `TrayStyle` and `TrayMotion` of the `DgToml` record directly after `PwPhiSites`; the entries `tray.style` (default `dg`) and `tray.motion` (default `full`) in `ConfigRules` directly after `pw.phi_sites`; two cases in `DgSettings.Lookup`
- [x] Run `rg -n 'phi_sites|PhiSites' native pkg/common pkg/skills-cli/src/config pkg/skills-test docs/config.md`, and add `tray.style` and `tray.motion` at each place that lists the config keys, the sections or the defaults (for example `DgTomlJson.cs` and the expected texts of `ConfigCommandTests.cs`)
- [x] Write each generated fixture again with its own generator (`native/tests/Dg.Core.Tests/Config/fixtures/generate.ts` and `native/tests/Dg.Config.Tests/fixtures/generate.ts`). `cases.json` and `cases.expected.json` of `Dg.Config.Tests` are generated too: their list output gains the two keys. Do not edit a generated file by hand, and do not merge one: after a rebase, run both generators again
- [x] Add four fixture cases to `native/tests/Dg.Core.Tests/Config/fixtures`: `ok-tray-style` (`[tray]` with `style = "system"` and `motion = "still"`), `err-tray-key` (`[tray]` with `color = "red"`), `err-tray-style-value` (`[tray]` with `style = "native"`) and `err-tray-motion-value` (`[tray]` with `motion = "slow"`)
- [x] Refuse `dg config set tray.style <value>` and `dg config set tray.motion <value>` in this release in both runtimes, before the config file is read: in `ConfigSetCommand.Run` beside the refusal of the send switches, and in `set` of `pkg/skills-cli/src/config/cli.ts` beside the same refusal. Each runtime keeps one list of held keys that holds `tray.style` and `tray.motion` only
- [x] Add two rows to the key table of `docs/config.md`, directly after the row `pw.phi_sites`. `tray.style`: type `string`, default `dg`, the values `dg` and `system`, and the sentence `The menu style of the taskbar ghost.` `tray.motion`: type `string`, default `full`, the values `full` and `still`, and the sentence `Keeps the taskbar ghost still.` Each row then has these two sentences: `This release reads the key; dg config set does not write it, and nothing uses it yet.` `A dg older than this release stops on a config file that has a [tray] section.`
- [x] Add no other key to `[tray]`, and add no code that reads `tray.style` or `tray.motion` for a behavior
- [x] Run the config specs of both runtimes and the docs spec: `bun test pkg/common/__tests__/dg-toml.spec.ts pkg/skills-cli/__tests__/config-command.spec.ts pkg/skills-test/__tests__/config-docs.spec.ts`, and `dotnet test` for `Dg.Core.Tests` and `Dg.Config.Tests`
- [x] Write the merge-order note for the pull request body into `## PR Notes`: bundle 041 (`pw.blood`) changes the same config files, fixtures and `docs/config.md`; the pull request that merges second runs both fixture generators again after its rebase

#### Testing Criteria
##### Contracts
- [x] Contract: `readDgToml` gives `tray.style` as `dg` and `tray.motion` as `full` for no file, for an empty file and for `[tray]` alone, and gives `system` and `still` for `[tray]` with `style = "system"` and `motion = "still"`
- [x] Contract: the native parser gives `TrayStyle.Dg` with `TrayMotion.Full`, and `TrayStyle.System` with `TrayMotion.Still`, for the same four inputs, and the parity fixture `ok-tray-style` has the same JSON from both runtimes
- [x] Contract: `[tray]` with `style = "native"` fails in the Bun parser and in the native parser with the same text. The text is the `mustBe` text of `pw.mode` with the key `tray.style` and the words `dg or system`, and it names line 2
- [x] Contract: `[tray]` with `motion = "slow"` fails in both parsers with the same text, with the key `tray.motion` and the words `full or still`
- [x] Contract: `[tray]` with `color = "red"` fails in both parsers with `tray.color is not a dg config key.` in the text
- [x] Contract: `ConfigRules.Defaults["tray.style"]` is `dg` and `ConfigRules.Defaults["tray.motion"]` is `full`; in `ConfigRules.DefaultKeys`, `tray.style` is directly after `pw.phi_sites` and `tray.motion` is directly after `tray.style`
- [x] Contract: with no config file, `dg config get tray.style` prints `dg` and `dg config get tray.motion` prints `full`, with exit code 0 in both runtimes; with `[tray]`, `style = "system"` and `motion = "still"` in the file, they print `system` and `still`
- [x] Contract: `dg config set tray.style system` exits 1 in both runtimes with the one stderr line `dg config: tray.style cannot be set in this release. Next: update dg.` and writes nothing to stdout; `dg config set tray.motion still` does the same with `tray.motion` in the line
- [x] Contract: after that refused command, the config file has the same bytes as before, and a config file that did not exist still does not exist
- [x] Contract: `docs/config.md` has exactly one row for each of the keys `tray.style` and `tray.motion`; each row names the type `string` and its default, and holds each of these texts: `taskbar ghost`, `dg config set does not write it`, `[tray]`
- [x] Happy path: the native `dg config list` shows `tray.style` with the value `dg` and `tray.motion` with the value `full` when no config file exists
- [x] Happy path: the native `dg config doctor` reports no problem for a config file whose only content is `[tray]` with `style = "system"`
- [x] Happy path: a hook that loads the config (`HookRuntime`) runs with exit code 0 when the config file holds a valid `[tray]` section
- [x] Edge: `[tray]` with `style = "DG"` (upper case) fails with the same text as `native`; the check is case-sensitive
- [x] Edge: `[tray]` with `style = 1` fails in both parsers and names `tray.style`
- [x] Edge: `tray = "x"` (a value in place of a table) fails in both parsers and names `tray`
- [x] Edge: `dg config set tray.style` with no value gives the same refusal as with a value, not the `set needs a value` text
- [x] Edge: `pkg/skills-test/__tests__/config-docs.spec.ts` passes: `docs/config.md` names the section `tray` and the keys `tray.style` and `tray.motion`
- [x] Error: `dg config set tray.color red` exits 1 with `tray.color is not a dg config key` in the text, as each unknown key does
- [x] Error: `dg config set tray x` exits 1 with `tray is not a dg config key` in the text and writes nothing: the section name alone is not a key
- [x] Error: `dg config get tray.color` exits 1 and names `tray.color`
- [x] Security: no path of this slice writes the config file for a `tray` key; a test runs each `dg config` verb with a `tray` key against a read-only config folder and sees no write error and no changed byte

#### Acceptance Criteria
- [x] Given a config file with `[tray]` and `style = "system"`, when a person runs `dg config get pw.mode` on this release in the native `dg` and in the Bun `dg`, and `dg config list` and `dg config doctor` in the native `dg`, then each command exits 0
- [x] Given this release, when a person or an agent runs `dg config set tray.style system`, then the command exits 1 and the config file is unchanged
- [ ] Given the full test suites of both runtimes, when they run, then each test writes `[tray]` only under its own temporary folder, and no file under the real home or the repo work tree changes
- [x] Given the key list of `[tray]`, when a reviewer reads both validators, then each one accepts exactly the keys `style` and `motion`
- [x] Given `docs/config.md`, when a person reads the rows `tray.style` and `tray.motion`, then each row says that this release only reads the key and that an older dg stops on the section
- [ ] Given bundle 041 merged first or second, when the generated fixtures are written again, then the config parity tests of both runtimes pass

### Slice 2 — spikes

#### Engineering
- [ ] This slice is the spike wave, three spikes in this order: size, memory and CPU; the Wayland panel; the type specimen. Its code lives on the branch `spike/taskbar_ghost`, is not merged and gets no pull request. Its output is the set of lines in `## Spike Results` of `plan.md`, written with `dg spec append-section <bundle>/plan.md --section "Spike Results" "<line>"`, and the files under `native/spikes` that later slices copy from the branch
- [ ] Stop and report when no line of `## Build Inputs` starts with `Gate 1: passed`; the main loop writes that line after `OPERATOR GATE 1` of `## PR Plan`. Each item marked `[desktop]` needs the reference desktop. Each item marked `[CI]` needs no display and runs on the build machine; the branch is not pushed
- [ ] The spike reads no real owner token, calls no real daemon, writes no config file and installs no login unit. Stop each program that the spike started, by its pid, before the slice ends
- [ ] [CI] Build `dg` for linux-x64 at the base commit and measure it with `native/tools/Dg.SizeReport`. Write the line `Baseline: raw <bytes>, zstd <bytes>, commit <id>, env <SDK version and OS>`. Compare a spike build only with the baseline that was built beside it
- [ ] [CI] Variant A: add a stub project under `native/spikes/tray-size` that references only `Dg.Core`, and a command `dg tray` in `Dg.Cli` that takes a lock file and waits. Measure the delta from the baseline
- [ ] [CI] Variant B: variant A plus the package `Tmds.DBus.Protocol` 0.95.2. It connects to the session bus, registers a StatusNotifierItem with the watcher, serves `org.freedesktop.DBus.Properties` for the item, and serves a DBusMenu with three items (`GetLayout`, `Event`, `AboutToShow`)
- [ ] [CI] Variant C: variant A plus a hand-written session-bus client on a Unix socket (EXTERNAL authentication, `Hello`, method call and reply, signal) that makes the same calls as variant B
- [ ] [CI] Build variants B and C with NativeAOT on the target framework of the repo. Record the count of trim and AOT warnings of each variant. A variant with one warning or more is rejected
- [ ] [CI] Measure raw and zstd bytes of each variant. Write the lines `Stub delta:`, `Tmds delta:` and `Own client delta:`, each with raw and zstd bytes
- [ ] Select the D-Bus client: keep `Tmds.DBus.Protocol` only when its raw delta is less than 150000 bytes above the delta of the own client and it has zero warnings; otherwise select the own client. Both deltas include the stub. Write the line `D-Bus client: tmds` or `D-Bus client: own`
- [ ] [CI] Lock: prove that an exclusive open (`FileShare.None`) of `<state>/tray/tray.lock` refuses a second process on Linux and that the lock is free after `kill -9` of the holder. When one of the two fails, use `flock` through libc as `Dg.Core/Process/Posix.cs` does. Write the line `Lock: fileshare` or `Lock: flock`
- [ ] [CI] Linker: add one type `SpikeWindowsOnly` that is used only behind `OperatingSystem.IsWindows()`, build linux-x64 with `IlcGenerateMapFile` set to `true`, and search the map file for that name. Write the line `Platform trim: yes` when the name is absent, else `Platform trim: no`
- [ ] [CI] Measure the idle stub of the selected variant (registered item, no swap) after 30 seconds: peak RSS with a temporary case `tray-idle` in `scripts/native-ram-budget.ts`, and PSS from `/proc/<pid>/smaps_rollup`. Write the line `Tray idle RSS: <bytes>, PSS: <bytes>`
- [ ] [CI] Measure the peak RSS of `dg --version` for the baseline and for the selected variant. Write the line `Version RSS delta: <bytes>`
- [ ] [desktop] Show a test icon in the tray host of the reference desktop with the selected client. One run is 5 minutes, with the person away from the desktop and no change of workspace. For the size 64, make four runs in this order: a still picture; 8 generated pictures swapped at 8 each second through `IconPixmap` and `NewIcon`; the same at 4 each second; a still picture again
- [ ] [desktop] For each run, measure the CPU time of the tray process, of the bar process and of the compositor process from `/proc/<pid>/stat` at the start and at the end, as percent of one core. Write one `CPU:` line for each run: size, rate, tray, bar, compositor, and the pids of the bar and the compositor. The cost of the bar and the compositor in a moving run is their value minus the larger value of the two still runs of that size
- [ ] Select by the CPU budget of `## Scope`. The size 64 is selected at full speed when its 8-each-second run is inside the budget of `jobs running` and its 4-each-second run is inside the budget of `on`. Else make the same four runs for 48, and then for 32, and stop at the first size that passes
- [ ] When no size passes at full speed, make one more run at 32 pixels with 2 swaps each second. Half speed is 4 each second for `jobs running` and 2 each second for `on`. A state whose half speed is also over its budget gets a still picture (rate 0)
- [ ] Write the lines `Icon size: <64|48|32>`, `Rate running: <8|4|0>` and `Rate on: <4|2|0>`. When both rates are 0, the icon size is 64
- [ ] [desktop] Show one picture with a red square at 50 percent alpha two times: with straight alpha bytes and with premultiplied bytes, both as ARGB32 in network byte order. Read the color of the square in a screenshot of the bar (for example with `grim`). Write the line `Pixmap alpha: straight` or `Pixmap alpha: premultiplied` for the one that is not too dark
- [ ] [desktop] Run `systemctl --user is-active graphical-session.target` and write the line `Graphical target: active` or `Graphical target: inactive`. With `inactive`, the login start of the ghost refuses on the reference desktop, and item 17 of `## Hand Check` cannot pass
- [ ] [desktop] Change the property `ItemIsMenu` of the registered item from false to true, and click the icon with the left button. Record if the bar draws the menu at once or only after the item is registered again. Write the line `ItemIsMenu: reread` or `reregister`
- [ ] [desktop] Read the keys `color-scheme` and `reduced-motion` of the namespace `org.freedesktop.appearance` from the interface `org.freedesktop.portal.Settings` on the reference desktop. Write the line `Desktop prefs source: portal, color-scheme <value or none>, reduced-motion <value or none>`, or `Desktop prefs source: none` when no portal answers. `none` for a key means that the portal of the desktop does not have it. The product reads no second source
- [ ] Write the line `Spike delta: raw <bytes>, zstd <bytes>` for the selected variant (stub, lock and D-Bus client)
- [ ] Stop rule S-1: stop and report to the person when the D-Bus part of the selected client is more than 250000 bytes raw. The D-Bus part is the raw delta of the selected variant minus the raw `Stub delta`
- [ ] Stop rule S-2: stop and report to the person when `Tray idle RSS` is more than 19000000 bytes. The stub has no picture cache, and the budget of the finished tray is 20000000 bytes
- [ ] Stop rule S-3: stop and report to the person when a still run is over the budget of the state `off`. Give the `CPU:` lines
- [ ] Stop rule S-4 (hard): stop when a variant makes `dg` larger than 18000000 bytes raw or 6800000 bytes zstd
- [ ] Stop rule S-5: stop and report when `Platform trim` is `no`, because the Linux code then also grows the Windows and macOS programs
- [ ] When a stop rule fires, write the last line `Spike: stop <rule>` with the measured value, start no later spike and end the slice
- [ ] The Wayland spike reuses the stub and the selected D-Bus client of the size spike
- [ ] Write the Wayland client as managed wire code on the Unix socket of `WAYLAND_DISPLAY`, with libc calls for `sendmsg` (file descriptor passing), `memfd_create`, `ftruncate` and `mmap`. Use no `libwayland-client` and no new package
- [ ] [desktop] Bind `wl_compositor`, `wl_shm`, `wl_seat`, `wl_output` and `zwlr_layer_shell_v1`. Create one layer surface of 340 by 300 logical pixels with a shared-memory buffer, and draw a solid panel with a 2-pixel border on it
- [ ] [desktop] Position: log the raw `Activate(x, y)` values of 5 left clicks on the test icon on each output, and the logical geometry of each output (`xdg_output`, or `hyprctl monitors -j`, which only reads). Write the line `Activate coords: global`, `Activate coords: output` or `Activate coords: zero`
- [ ] [desktop] When the coordinates are not `zero`, anchor the surface to the edge of the bar and set the margin so that the panel is under the click point. Find the center of the real icon in a screenshot of the bar (for example with `grim`, by a search for the pixels of the test icon). Write the line `Hint error px: <largest horizontal distance in logical pixels>`, or `Hint error px: none` when the coordinates are `zero`
- [ ] Select the anchor: `hint` when the coordinates are not `zero` and the largest error is at most 24 logical pixels; otherwise `corner` (the corner of the output on the side of the bar where the tray is). `corner` is the result to expect with waybar. Write the line `Panel anchor: hint` or `Panel anchor: corner`
- [ ] [desktop] Close on a click outside, three candidates in this order: (1) the layer surface asks for `on_demand` keyboard focus and closes when it loses the focus; (2) a second, fully transparent layer surface covers the output under the panel and closes the panel on a button press; (3) a child `xdg_popup` with a grab. Test each candidate with a click on a window, on the empty desktop and on the bar; it passes only when the panel closes in the three cases. Candidate 1 is expected to fail on the empty desktop
- [ ] [desktop] For the first candidate that passes, record if the click outside also reaches the thing under it. Write the lines `Close method: focus`, `backdrop` or `popup`, and `Click passes through: yes` or `no`
- [ ] [desktop] Keyboard: with the selected close method, open the panel, do not click it, press Tab, Enter and Escape, and log the evdev key codes 15, 28 and 1. Try the focus mode `on_demand` first, then `exclusive`. Write the line `Keyboard before click: on_demand`, `Keyboard before click: exclusive` or `Keyboard before click: none`. With `exclusive`, record in the line that typing in other windows is blocked while the panel is open
- [ ] [desktop] Pointer: log `enter`, `motion`, `button` and `leave` events in surface coordinates, and redraw a hover mark on motion, with at most one frame for each frame callback of the compositor
- [ ] [desktop] Scale: read `wl_output.scale` and `preferred_buffer_scale` when the compositor sends it. Draw with a buffer scale of 2 on an output of scale 2 and record if the border is 4 device pixels wide. When no output has scale 2 and the `Gate 1:` line of `## Build Inputs` says `headless output yes`, make a headless output of scale 2 (`hyprctl output create headless`), test on it and remove it. Write the line `Buffer scale: ok`, `Buffer scale: not tested` or the fault
- [ ] [desktop] Select the layer (`top` or `overlay`) on which the panel shows above a full-screen window of the reference desktop. Write the line `Layer: top` or `overlay`
- [ ] [CI] Run the same client against a fake compositor on a socket pair: the fake sends the globals, a `configure` event and one pointer button event, and checks the requests that the client sends. Keep the fake in `native/spikes/tray-wayland/Fake`; the panel slice copies it
- [ ] [CI] Write the line `Wayland delta: raw <bytes>, zstd <bytes>`: the size with the Wayland client linked in, minus the size of the selected variant of the size spike
- [ ] Write the line `Spike total: raw <bytes>, zstd <bytes>`: the `Spike delta` of the size spike plus the `Wayland delta`
- [ ] [desktop] Measure the time from `Activate` to the first `commit` with a buffer, for the first show (cold) and for the fifth show (warm). Write the lines `Show ms cold: <number>` and `Show ms warm: <number>`
- [ ] Stop rule W-1: stop and report to the person when no close candidate passes. The options for the person are: close by Escape and by a second click on the ghost only; or the system style only on Wayland
- [ ] Stop rule W-2: stop and report to the person when `Keyboard before click` is `none` with the selected close method
- [ ] Stop rule W-3: stop and report to the person when `Spike total` is more than 450000 bytes raw or more than 170000 bytes zstd. The model, the renderer, the glyphs and the settings code still come, planned at 350000 bytes raw and 130000 bytes zstd, and the cap is 800000 and 300000
- [ ] Stop rule W-4: stop and report when the compositor of the reference desktop does not offer `zwlr_layer_shell_v1`
- [ ] Type spike [CI]: create `scripts/tray-glyphs.ts` (Bun). It reads font files that the caller names, checks each against a SHA-256 that the script pins, and writes the glyph outlines as quadratic curves, with each composite glyph flattened, and their advance widths into `native/spikes/tray-type/GlyphData.bin`. The font files are not checked in. The script holds the name, the version, the source URL and the SHA-256 of each font file as data. Add no dependency
- [ ] The baked faces are Roboto Regular, Roboto Bold and Roboto Mono Regular, and the two letters `G` and `e` of Roboto Light for the brand word. Roboto is the first face with an open license (Apache 2.0) in the font list of the prototype. The code points are U+0020 to U+007E, U+00A0 to U+00FF and U+2026
- [ ] [CI] Write the line `Glyph data: <bytes>`. Stop rule T-1: when the file is more than 90000 bytes, pack it with delta and varint coding and measure again; when it is still more than 90000 bytes, stop and report to the person. The options for the person are a higher limit, or accented letters drawn as their base letter
- [ ] [CI] Write three files under `native/spikes/tray-type`: `Rasterizer.cs`, a pure class that fills polygons with the nonzero rule and 4 by 4 supersampling into premultiplied ARGB32 pixels and flattens quadratic curves; `Glyphs.cs`, which measures and draws a text run at a pixel size times the scale, with letter spacing, no kerning and no shaping; and `Png.cs`, which writes and reads 8-bit RGBA PNG files with `System.IO.Compression.ZLibStream`
- [ ] The three files call no OS function for drawing and no `Math` function whose result can differ between systems (`Sin`, `Cos`, `Pow`). The render slice copies them byte for byte, so they are product code: no inline comment, and the code rules of the repo apply
- [ ] [CI] Write the type specimen with that code into `native/spikes/tray-type/specimen`: `specimen-dark@1.png`, `specimen-dark@2.png`, `specimen-light@1.png` and `specimen-light@2.png`. Each one shows, on the panel color and in the ink color of its theme (`#111111` and `#e8e8e8`, or `#ffffff` and `#0a0a0a`): `DeeGee` at 19 pixels with `Dee` in bold and `Gee` in light; `RUNNING` at 11 pixels with letter spacing 0.06 em; `nightly-backup` at 14 pixels; `OPEN BOARD` at 12 pixels with letter spacing 0.08 em; and the line `12:00:01 backup done, 3 files` in Roboto Mono at 12 pixels
- [ ] Commit the specimen files on the spike branch and write the line `Specimen files: native/spikes/tray-type/specimen`
- [ ] When no stop rule fired, write the last line `Spike: pass`. Stop each program that the spike started, by its pid. The person looks at the specimen at `OPERATOR GATE 2`; after the acceptance the main loop writes the line `Type specimen: accepted <date>`

#### Testing Criteria
##### Contracts
- [ ] Contract: `## Spike Results` holds exactly one line for each of these prefixes: `Baseline:`, `Stub delta:`, `Tmds delta:`, `Own client delta:`, `D-Bus client:`, `Lock:`, `Platform trim:`, `Tray idle RSS:`, `Version RSS delta:`, `Icon size:`, `Rate running:`, `Rate on:`, `Pixmap alpha:`, `Graphical target:`, `ItemIsMenu:`, `Desktop prefs source:`, `Spike delta:`, `Activate coords:`, `Hint error px:`, `Panel anchor:`, `Close method:`, `Click passes through:`, `Keyboard before click:`, `Buffer scale:`, `Layer:`, `Show ms cold:`, `Show ms warm:`, `Wayland delta:`, `Spike total:`, `Glyph data:`, `Specimen files:`
- [ ] Contract: each byte value in those lines is an integer with no unit, and each CPU value is a number with one decimal place
- [ ] Contract: `## Spike Results` holds one `CPU:` line for each run that the spike made: four lines for each size that it measured, and one more when it made the 2-each-second run
- [ ] Contract: the last line of the spike is `Spike: pass`, or `Spike: stop <rule>` with one of the rules S-1 to S-5, W-1 to W-4 and T-1
- [ ] Contract: `D-Bus client:` is `tmds` only when the Tmds raw delta minus the own client raw delta is less than 150000 and the Tmds build had zero warnings
- [ ] Contract: `Rate running:` is 8 only when the 8-each-second run of the selected size is inside the budget of `jobs running`, and `Rate on:` is 4 only when its 4-each-second run is inside the budget of `on`
- [ ] Contract [CI]: two runs of the specimen writer give the same bytes for each of the four specimen files
- [ ] Contract: `Panel anchor:` is `hint` only when `Activate coords:` is not `zero` and `Hint error px:` is at most 24
- [ ] Contract: `Spike total:` equals the sum of the `Spike delta:` line and the `Wayland delta:` line
- [ ] Contract [CI]: `GlyphData.bin` is at most 90000 bytes, or the last line is `Spike: stop T-1`
- [ ] Happy path [CI]: the stub of the selected variant registers its item on a private bus with a fake watcher, and the fake watcher receives `RegisterStatusNotifierItem` one time
- [ ] Happy path [CI]: a second start of the stub while the first holds the lock exits, and the first keeps running
- [ ] Happy path [CI]: against the fake compositor, the client sends `get_layer_surface`, `set_size` with 340 and 300, `set_anchor`, `set_margin`, `commit`, and `ack_configure` with the serial of the fake
- [ ] Happy path [CI]: the client passes one shared-memory file descriptor to the fake compositor, and the pool size is 340 times 300 times 4 bytes at scale 1
- [ ] Happy path [desktop]: `Show ms warm:` is at most 150 and `Show ms cold:` is at most 400
- [ ] Happy path [CI]: `Png.cs` reads a file that it wrote and gives the same pixels
- [ ] Edge [CI]: after `kill -9` of the lock holder, a new stub takes the lock within 1 second
- [ ] Edge [desktop]: with the stub stopped, the bar shows no test icon and no stub process is left (`pgrep -f 'dg tray'` finds none that the spike started)
- [ ] Edge [desktop]: a second left click on the test icon while the panel shows closes the panel
- [ ] Edge [desktop]: the panel closes on a click on the bar itself, outside the icon
- [ ] Edge [CI]: when the fake compositor sends no `zwlr_layer_shell_v1` global, the client reports `no layer shell` and exits with no crash
- [ ] Error: when a stop rule fires, `## Spike Results` names the rule and the measured value, and no later slice has a commit
- [ ] Error [CI]: when the fake compositor closes the socket, the client ends with no crash and no busy loop (its CPU time over the next 2 seconds is less than 50 ms)
- [ ] Performance [desktop]: each `CPU:` line comes from a run of at least 300 seconds
- [ ] Security: the spike branch holds no owner token, no page code and no real job name; `rg -n 'owner.token' native/spikes` finds only a path constant or nothing
- [ ] Security: no file outside the spike work tree and the temporary folders of the spike changed during the desktop runs (no config file, no login unit, no waybar config), and an output that the spike made is removed
- [ ] Security: the spike draws only a test panel with fixed text; it shows no job name and reads no file under the dg state folder

#### Acceptance Criteria
- [ ] Given the base commit, when the spike ends with `Spike: pass`, then the person can read the size, the memory and the CPU cost of the tray, and the icon size and the two rates that follow from them, from `## Spike Results` with no other file
- [ ] Given a selected D-Bus client, when the Linux icon slice starts, then it reads the client, the lock kind, the icon size, the two rates, the alpha kind and the `ItemIsMenu` rule from `## Spike Results` and makes none of those choices again
- [ ] Given a stop rule fired, when the main loop reads `## Spike Results`, then it finds the rule, the number and the options to give to the person, and no product slice of the Linux release started
- [ ] Given the spike ended, when the person looks at the desktop, then no test icon, no test panel, no output that the spike made and no spike process is left
- [ ] Given the desktop has no `reduced-motion` key, when the main loop reads the line, then it knows that only the switch `Keep the ghost still` stops the motion on that desktop
- [ ] Given `Spike: pass`, when the panel slice starts, then it reads the coordinates kind, the anchor, the close method, the keyboard mode and the layer from `## Spike Results` and makes none of those choices again
- [ ] Given the reference desktop, when the person clicks the test icon, then a square panel shows under the bar near the icon, and a click anywhere outside it closes it
- [ ] Given the test panel shows and nobody clicked it, when the person presses Escape, then the spike logs key code 1
- [ ] Given the four specimen files, when the person looks at them at `OPERATOR GATE 2`, then the person accepts the text as sharp enough, or the main loop has the notes before any panel code exists

### Slice 3 — tray-core

#### Engineering
- [ ] This slice starts pull request 2. Stop and report when `## Spike Results` has no line that starts with `Spike: pass`, when it has no line that starts with `Type specimen: accepted`, or when pull request 1 is not merged into the base
- [ ] Read the lines `D-Bus client:`, `Lock:` and `Baseline:` of `## Spike Results` and `## Code Structure` before the first change
- [ ] Stop and report when `.agents/prototype/anim-2.ts`, `.agents/prototype/menu-2.ts`, `.agents/prototype/ghost-animations/NOTES.md` or `.agents/prototype/ghost-menu/NOTES.md` is absent at the base. The main loop commits the prototype folder together with this bundle; the render slice reads it
- [ ] Create `native/src/Dg.Tray/Dg.Tray.csproj` with one project reference, `Dg.Core`, and `InternalsVisibleTo` for `Dg.Tray.Tests`. Add it to `native/Dg.slnx`, and reference it from `native/src/Dg.Cli/Dg.Cli.csproj`. Create `native/tests/Dg.Tray.Tests` in the shape of `native/tests/Dg.Phone.Tests`
- [ ] Move the header name: `CliWire.OwnerTokenHeader` becomes `OwnerToken.Header` in `native/src/Dg.Core/Daemon/OwnerToken.cs`, and `CliWire.OwnerTokenHeader` stays as an alias so that no call site changes
- [ ] Create `Model/TrayState.cs`: a sealed record with `Daemon` (`Off`, `On`, `Problem`), `Busy` (`None`, `Starting`, `Stopping`, `Restarting`), `Jobs` (immutable array of `JobRow`), `PendingJobs` (the names of the jobs that have an action in progress), `Style` (`Dg`, `System`), `Motion` (`Full`, `Still`), `BoardLive` (bool) and `Version`
- [ ] Create `Model/JobRow.cs`: a sealed record with `Name` (the exact value of the key `label` on the wire), `Shown` (`Running`, `Waiting`, `Stopped`, `Failed`), `Allowed` (flags `Start`, `Stop`, `Restart`, `Log`), `Detail` (plain text) and `LogFile`
- [ ] Create `Model/JobStateMap.cs`, the one place that maps a `/jobs` row to `Shown` and `Allowed`. Rules: `running` is Running with Stop, Restart and Log; `scheduled` is Waiting with Log; `disabled` is Stopped with Log; `invalid` is Failed with Log; `backoff` is Failed with Stop, Restart and Log; `stopped` whose `lastExit` starts with `failed to start` is Failed with Start and Log; each other `stopped` is Stopped with Start and Log
- [ ] In `JobStateMap`, a row of a scheduled job never allows Start, Stop or Restart. A scheduled row has the state `scheduled` or `disabled`, or it holds the key `nextRunAt` or `lastRunAt`, also with a null value. A row with no `logFile` does not allow Log, and a row whose name is in `PendingJobs` allows only Log. The body of `GET /jobs` is an object with the member `jobs`
- [ ] Create `Model/IconState.cs` with one pure function: `Problem` when the daemon state is Problem; else `Running` when one job or more is Running; else `On` when the daemon is On; else `Off`
- [ ] Create `Model/PlainText.cs` with `Clean(text)`: it removes ANSI escape sequences, C0 and C1 control characters, and the direction controls U+061C, U+200E, U+200F, U+202A to U+202E and U+2066 to U+2069. The renderer, the system menu and the tooltip show only cleaned text
- [ ] Create `Model/DaemonPoll.cs`. One poll reads the pid file and `GET /healthz` through `DaemonLiveness` with its 1.5 second limit, then `GET /jobs` and `GET /sessions/local` with the header `OwnerToken.Header` and a limit of 3 seconds each, and `tray.style` and `tray.motion` through `DgSettings`. It uses `ILoopbackHttp`, `OwnerToken.Read`, `DaemonStartup.LoopbackHostHeader`, `TimeProvider` and `DgPaths` of `Dg.Core`
- [ ] `DaemonPoll` does not use `DaemonResolver`, deletes no pid file, prints nothing, sends no `Origin` header, reads the owner token again for each poll, and holds no connection open between two polls
- [ ] `DaemonPoll` reports the daemon as `Problem` only after two polls in a row found a pid that `LegacyDaemonIdentity.Identify` names as the dg daemon and no `/healthz` answer. One such poll keeps the state of the poll before it. A pid that is not the dg daemon gives `Off`
- [ ] While `Busy` is `Stopping` or `Restarting`, the poll never reports `Problem`, and it keeps the last job list
- [ ] When `/healthz` answers and `GET /jobs` fails or passes its limit, the poll keeps the job list of the poll before it and writes one line to the tray log
- [ ] `DaemonPoll` sets `BoardLive` to true when `GET /sessions/local` lists one session or more, and to false for an empty list, an error or a stopped daemon. It reads only the session ids of that body. The body also holds session tokens and folders; the tray keeps and logs none of them
- [ ] A config file that cannot be parsed gives the style `Dg`, the motion `Full` and one line in the tray log; the poll does not fail
- [ ] Create `Model/ATrayAction.cs`: an abstract record with the six sealed cases `Start(ATarget)`, `Stop(ATarget, Confirm)`, `Restart(ATarget, Confirm)`, `ViewLog(job)`, `OpenBoard` and `OpenSettings`; `ATarget` is `Daemon` or `Job(name)`; `Confirm` is `None`, `Regular` or `Forced`, the confirm step that the person saw. Create `Model/AActionResult.cs`: `Done`, `Refused(Reason)` with the reasons `NoSession`, `NoNativeDaemon` and `NotAllowed`, and `Failed(Message)`. No action throws to its caller
- [ ] Create `Model/ConfirmRule.cs`, a pure function of state and action: Stop and Restart of the daemon need a confirm; in the `Problem` state the confirm is the forced kind; each other action needs none. It returns the texts of the Contracts items
- [ ] Create `Model/ActionRunner.cs`. Daemon start, stop and restart go through `TraySeams`; a stop or a restart with `Confirm.Forced` passes force. Job start and stop are `POST /jobs/<name>/start` and `/stop` with the owner token header and the name percent-encoded, with a limit of 250 seconds for a stop; job restart is stop, then start after the stop answered
- [ ] `ActionRunner` refuses with `NotAllowed`: an action that the `Allowed` flags or the daemon state do not permit; a daemon stop or restart with `Confirm.None`; `Confirm.Forced` when a new poll says `On`; `Confirm.Regular` when a new poll says `Problem`; each action while `Busy` is not `None`; and an action on a job whose name is in `PendingJobs`. A daemon action sets `Busy`, and a job action puts the name into `PendingJobs` until its request ends; both run in the background while the poll goes on
- [ ] When a regular stop or restart ends with the `did not stop within` error of the stop verb, the result is `Failed` with the text `DeeGee did not stop in time.`, `Busy` goes back to `None`, and the next polls decide the state
- [ ] `ActionRunner` for `OpenBoard`: with `BoardLive` false it returns `Refused(NoSession)` and sends no request; else it takes the first session of `GET /sessions/local`, sends `POST /chat/code` with the owner token header and the body `{"sessionId":"<id>"}`, and returns the board URL with the one-time code, in the form that `dg` already uses for the board page (the key `_chatcode` of `ChatFormat`). A 429 answer gives `Failed` with `too many requests`
- [ ] `ActionRunner` for `OpenSettings`: with the daemon not `On` it returns `Refused(NotAllowed)`; else it sends `POST /settings/link` with the owner token header; status 404 gives `Refused(NoNativeDaemon)`; status 200 gives the URL to open
- [ ] `ActionRunner` for `ViewLog`: it returns the last 8 lines of the `LogFile` of the row through `LogTail.Read` of `Dg.Core`, each line cleaned with `PlainText.Clean`. A `LogFile` that is not inside the dg log folder after full path resolution gives `Refused(NotAllowed)`. A file that does not exist gives no lines
- [ ] Create `TraySeams.cs`: a sealed record of delegates for daemon start, daemon stop (regular or force), daemon restart, and the tray login unit (install, remove, status). Create `native/src/Dg.Cli/TrayWiring.cs`, which builds the daemon delegates from `LifecycleVerbs.System`, `StartVerb.StartAsync`, `StopVerb.StopAsync` and `RestartAsync` with writers on `Stream.Null`, and turns a `DaemonCliException` into `Failed(message)`. The login unit delegates return `Failed` with `not built yet` until the settings API slice
- [ ] Create `TrayCommand.cs` and add it to `CompositionRoot.Commands()`. `dg tray state` prints the state one time and exits 0, also when the daemon is stopped. `dg tray state --json` prints the one-line JSON of the Contracts item
- [ ] `dg tray` with no more words takes the lock `<state>/tray/tray.lock` in the way that the `Lock:` line names, and writes one JSON line with `pid` and `version` into it. When another copy holds the lock, it prints `dg tray: already running (pid <pid>).` and exits 0. The folder is `Path.Join(paths.StateDir, "tray")`; add no field to `DgPaths`
- [ ] In this slice, `dg tray` has no host. After it took the lock it prints `dg tray: the taskbar ghost is not built for this system yet.` to stderr and exits with code 3. The same text and code stay for Windows and macOS until their bundles
- [ ] Add the word `tray` to the top-level words of `dg`: find how a word reaches `dg help`, the completion data and the native route table (`pkg/dg/src/flat.ts`, `pkg/dg/src/fixed-routes.ts`, `scripts/native-routes.ts`, `scripts/native-completion.ts`), add `tray` as a word that `dg` itself owns, with the description `show the DeeGee ghost in the taskbar (dg tray)`, and write each generated file again with its own generator
- [ ] With the native front door off (`DG_FRONT=0` or `front.enabled = false`), the Bun `dg` answers each `dg tray` command with the error of the Contracts item and exit code 1. Record this in the parity tests as the written exception for a native-only command
- [ ] Write one ADR pair with the next free number in `docs/adr` and `.agents/decisions`, same file name in both: it amends ADR 0058 (a native-only project `Dg.Tray` and a native-only command with no Bun twin), ADR 0031 (the settings link that the owner token mints with no session; built in the settings API slice) and ADR 0004 (a loopback route that the owner token alone opens), and it records the `[tray]` gap release and the size cap of 800000 and 300000 bytes. Run the ADR index generator
- [ ] Run the cases `version` and `completion` of `scripts/native-ram-budget.ts`: `Dg.Cli` links `Dg.Tray` from this slice on. Handle a miss as `## Size Ledger` says for a budget file
- [ ] Write the two JSON samples of `dg tray state --json` (one running job; no pid file) into `native/tests/Dg.Tray.Tests/fixtures/tray-state-on.json` and `tray-state-off.json`. The contract tests of this slice and the docs test of the last slice both read them
- [ ] Put one test into `native/tests/Dg.Daemon.Tests/Services`: it pins the `lastExit` texts that `JobStateMap` reads (the start of `failed to start: `, and what the daemon writes for the exit codes 0 and 3 and for SIGTERM), so a change of those texts fails a test that names the tray
- [ ] Each test of this slice uses a new temporary state folder, a test owner token, a fake `ILoopbackHttp` and the invented job names of `## Scope`. No test starts a daemon or reads a file outside its temporary folder
- [ ] Do the size step of `## Size Ledger` and add the line of this slice to that section

#### Testing Criteria
##### Contracts
- [ ] Contract: `dg tray state --json` with one running job prints exactly one line: `{"daemon":"on","icon":"running","busy":"none","style":"dg","motion":"full","boardLive":false,"version":"<dg version>","jobs":[{"name":"nightly-backup","shown":"running","allowed":["stop","restart","log"],"detail":"<text>"}]}`, and exits 0
- [ ] Contract: the values of that JSON are: `daemon` one of `off`, `on`, `problem`; `icon` one of `off`, `on`, `running`, `problem`; `busy` always `none` in this command; `style` one of `dg`, `system`; `motion` one of `full`, `still`; `shown` one of `running`, `waiting`, `stopped`, `failed`; `allowed` a subset of `start`, `stop`, `restart`, `log` in that order
- [ ] Contract: with no pid file, `dg tray state --json` prints `{"daemon":"off","icon":"off","busy":"none","style":"dg","motion":"full","boardLive":false,"version":"<dg version>","jobs":[]}` and exits 0
- [ ] Contract: `JobStateMap` gives these results for the wire states: `running` to Running with `stop, restart, log`; `scheduled` to Waiting with `log`; `disabled` to Stopped with `log`; `invalid` to Failed with `log`; `backoff` to Failed with `stop, restart, log`; `stopped` with `lastExit` `failed to start: <reason>` to Failed with `start, log`; `stopped` with `lastExit` `killed by SIGTERM` or `exit 0` or `exit 3` to Stopped with `start, log`
- [ ] Contract: the `lastExit` texts in the `JobStateMap` tests are the literals that the test in `Dg.Daemon.Tests/Services` pins against the daemon code, so a change of those texts fails a test
- [ ] Contract: `IconState` is `Problem` for a Problem daemon with running jobs, `Running` for an On daemon with one running job, `On` for an On daemon with no running job, and `Off` for an Off daemon
- [ ] Contract: the confirm text of a regular stop is the title `Stop DeeGee?` and the body `Running jobs stop and agent sessions end.`; of a regular restart, `Restart DeeGee?` and `Running jobs stop, agent sessions end, and enabled jobs start again.`
- [ ] Contract: in the `Problem` state the confirm titles are `Force stop DeeGee?` and `Force restart DeeGee?`, and the body of both starts with `DeeGee does not answer. This kills DeeGee and each running job now.`
- [ ] Contract: no confirm text holds the word `Phone`
- [ ] Contract: `Dg.Tray.csproj` has exactly one project reference, and it is `Dg.Core`
- [ ] Contract: with the fake HTTP client recording each request of 20 polls and of each action kind, the set of request paths is a subset of: `/healthz`, `/jobs`, `/jobs/<name>/start`, `/jobs/<name>/stop`, `/sessions/local`, `/chat/code`, `/settings/link`
- [ ] Contract: no recorded request has an `Origin` header, and each request but `/healthz` has the header `OwnerToken.Header` with the test token
- [ ] Contract: with `DG_FRONT=0`, `dg tray state` prints the one stderr line `dg tray needs the native dg program. Next: unset DG_FRONT, or set front.enabled to true.` and exits 1
- [ ] Contract: a second `dg tray` while a first holds the lock prints `dg tray: already running (pid <pid of the first>).` and exits 0; the lock file holds one JSON line with `pid` and `version`
- [ ] Contract: `dg tray` with a free lock prints `dg tray: the taskbar ghost is not built for this system yet.` to stderr and exits 3, and the lock is free after it
- [ ] Happy path: `dg help` lists `tray` with its description, and `dg __complete tray` offers `state`
- [ ] Happy path: `Stop(Daemon, Regular)` in the `On` state calls the stop delegate one time with force false; `Stop(Daemon, Forced)` in the `Problem` state calls it with force true
- [ ] Happy path: restart of the job `mail-sync` sends `POST /jobs/mail-sync/stop`, and sends `POST /jobs/mail-sync/start` only after the stop answered
- [ ] Happy path: `OpenBoard` with one live session sends `GET /sessions/local`, then `POST /chat/code` with the body `{"sessionId":"<id of that session>"}`, and returns a URL on `127.0.0.1`
- [ ] Happy path: `ViewLog` of a job with a 20-line log returns the last 8 lines
- [ ] Edge: one poll with a live pid and no `/healthz` answer keeps `daemon` at `on`; the second such poll in a row gives `problem`; one answered poll gives `on` again
- [ ] Edge: a job named `a b/c` is sent as `/jobs/a%20b%2Fc/start`
- [ ] Edge: `PlainText.Clean` removes `ESC [ 31 m`, U+202E and U+0007 from a line and keeps each other character of it
- [ ] Edge: a `running` row that holds the key `nextRunAt` with a null value has only `log` in `allowed`
- [ ] Edge: a config file that does not parse gives `style` `dg` and exit code 0 for `dg tray state`
- [ ] Edge: the owner token file changes between two polls; the second poll sends the new token
- [ ] Edge: with a fake clock, a regular stop takes 255 seconds and `/healthz` does not answer in that time; each poll keeps `daemon` at its last value and `busy` at `stopping`, and no poll reports `problem`
- [ ] Edge: two presses of stop for the job `mail-sync` inside one second send one `POST /jobs/mail-sync/stop`; the second press returns `Refused(NotAllowed)`
- [ ] Edge: `/healthz` answers and `GET /jobs` does not answer for 3 seconds; the poll ends, `daemon` is `on`, and the job list is the one of the poll before it
- [ ] Edge: a pid file whose pid is a live process that is not the dg daemon gives `off`, also after two polls
- [ ] Edge: `docs/adr` and `.agents/decisions` each hold one new file with the same file name, and the decision record names the paths `native/src/Dg.Tray/**` in its `Covers` line
- [ ] Error: `Stop(Daemon, None)` returns `Refused(NotAllowed)`, and the stop delegate is not called
- [ ] Error: `Stop(Daemon, Forced)` when a new poll says `On` returns `Refused(NotAllowed)`, and the stop delegate is not called; `Stop(Daemon, Regular)` when a new poll says `Problem` does the same
- [ ] Error: a stop delegate that fails with the `did not stop within` error gives `Failed` with `DeeGee did not stop in time.`, and `busy` is `none` after it
- [ ] Error: `POST /chat/code` with status 429 returns `Failed`, and the message holds no code
- [ ] Error: `ViewLog` of a row whose `LogFile` is outside the dg log folder, or leaves it through `..` or a symlink, returns `Refused(NotAllowed)` and opens no file; a `LogFile` that does not exist returns no lines
- [ ] Error: an action while `Busy` is `Stopping` returns `Refused(NotAllowed)` and sends no request
- [ ] Error: `OpenBoard` with no live session returns `Refused(NoSession)` and sends no `POST`
- [ ] Error: `OpenSettings` with a 404 answer returns `Refused(NoNativeDaemon)`; with the daemon `Off` it returns `Refused(NotAllowed)` and sends no request
- [ ] Error: `POST /jobs/feed-watch/start` with status 500 returns `Failed` with the error text of the body, cleaned and cut to 200 characters
- [ ] Error: a `DaemonCliException` from the stop delegate becomes `Failed(message)`; no exception leaves `ActionRunner`
- [ ] Performance: one poll against the fake client with 50 jobs takes at most 5 ms as the median of 50 runs
- [ ] Security: the tray log, the JSON output and each `Failed` message never hold the owner token, a page code, a session token or a session folder; a test scans them for the test token, the test code, a test session token and a test folder
- [ ] Security: the `ATrayAction` type has exactly six cases, and a test fails when a case is added without a change of the allow list of request paths

#### Acceptance Criteria
- [ ] Given a daemon with the four invented jobs in the states running, scheduled, stopped and backoff, when a person runs `dg tray state`, then the output shows DeeGee as on and the four jobs as running, waiting, stopped and failed
- [ ] Given the daemon is stopped, when a person runs `dg tray state --json`, then the command exits 0 and reports `off` with no jobs, and starts no daemon
- [ ] Given a silent daemon, when the stop action runs after the forced confirm, then the daemon stop runs with force, and the confirm text said that each running job is killed
- [ ] Given a regular stop that takes minutes, when a person looks at the state, then it says `stopping`, and no forced stop is possible until the stop ended
- [ ] Given the full action list of the tray, when a reviewer reads `ATrayAction` and the request allow list test, then no approval, no secret read, no `job add` and no `job enable` is possible through the tray
- [ ] Given two starts of `dg tray`, when the second starts, then it names the pid of the first and exits 0
- [ ] Given the Bun `dg` with the front door off, when a person runs `dg tray`, then the error says that the command needs the native program
- [ ] Given this slice is merged alone, when a person updates `dg`, then nothing new shows on the desktop and no login unit exists

### Slice 4 — render

#### Engineering
- [ ] This slice draws the approved ghost (prototype `ghost-animations`, round 2, variant E) and the approved drop-down (prototype `ghost-menu`, round 2, variant A, with `Settings` in place of `System style`). Before the first change, read `prototype/slice_4_ACCEPTED.md` and `prototype/slice_5_ACCEPTED.md` of the bundle, the two `NOTES.md` files under `.agents/prototype`, the `frame` function of `.agents/prototype/anim-2.ts`, and the CSS and the variant `A` of `.agents/prototype/menu-2.ts`. The CSS is the source of each size and color. The accepted screenshots are review pages with browser fonts and are not a pixel source
- [ ] Copy these files from the branch `spike/taskbar_ghost` with `git show spike/taskbar_ghost:<path>`, byte for byte but for the namespace lines: `scripts/tray-glyphs.ts`; `native/spikes/tray-type/GlyphData.bin` to `native/src/Dg.Tray/Render/GlyphData.bin`; `Rasterizer.cs` and `Glyphs.cs` of `native/spikes/tray-type` to `native/src/Dg.Tray/Render`; `Png.cs` to `native/tests/Dg.Tray.Tests/Shared`; and the four files of `native/spikes/tray-type/specimen` to `native/tests/Dg.Tray.Tests/golden`. Stop and report when the branch or a file is absent
- [ ] Add a test that draws the four specimens with the product code and compares the bytes with the copied files. The person accepted those files at `OPERATOR GATE 2`: a change of `Rasterizer.cs`, `Glyphs.cs` or `GlyphData.bin` that moves one specimen pixel needs a new acceptance at `OPERATOR GATE 3`
- [ ] Create `native/src/Dg.Tray/Host/Pixmap.cs`: a sealed record with `Width`, `Height` and `Pixels` (`ReadOnlyMemory<uint>`, premultiplied ARGB32, row by row from the top), and `ToSni()`, the bytes that a StatusNotifierItem takes: ARGB32 in network byte order, with straight or premultiplied alpha as the `Pixmap alpha:` line of `## Spike Results` says
- [ ] Extend `Render/Rasterizer.cs` for the ghost: a solid color with an opacity, a vertical gradient of two colors, cubic curves, and a stroke of a given width with round joins and round ends, which it turns into polygons. Its input is polylines and quadratic or cubic curves only. A circle, an ellipse and the arc of the body are four cubic curves each, and round joins and ends come from one fixed unit-circle table. It has no SVG arc parser, and its fill rule stays nonzero
- [ ] The rasterizer calls no OS function and no `Math` function whose result can differ between systems (`Sin`, `Cos`, `Pow`); arcs and curves come from fixed tables or from add, multiply, divide and square root only. Its output for the same input is the same bytes on each system
- [ ] Create `native/src/Dg.Tray/Render/GhostFrames.cs`: one record for a frame (fill colors, opacity, line color, face, ink color, tail, dx, dy, light) and one function that draws a frame at a given pixel size. The shapes are those of `frame` in `anim-2.ts`: view box `14 14 100 100`; the body path `M30 98V64A34 34 0 0 1 98 64V98` closed by tail 0 or tail 1; two eyes; the faces `fwd`, `left`, `right`, `shut`, `scared` and `wide`
- [ ] Create `native/src/Dg.Tray/Render/GhostClips.cs` with the four clips as data. `Running`: 8 frames in a loop, at the rate of the `Rate running:` line of `## Spike Results` (8 or 4 each second; with 0 the clip is its rest frame); frame i has tail `(i >> 1) % 2`, dx from the table `-8, -5.657, 0, 5.657, 8, 5.657, 0, -5.657` and dy 2 for i of 0, 1, 4, 5 and -2 for the other four
- [ ] `On`: 8 frames in a loop, at the rate of the `Rate on:` line (4 or 2 each second; with 0 the clip is its rest frame), with the faces `left, left, left, shut, right, right, right, shut`. `Off`: one still frame with the fill `#a6adc8` to `#7f849c`, opacity 0.6 and the face `shut`
- [ ] `Problem`: 10 frames, 10 each second, one time, then hold the last. Frames 0 and 1 are the normal ghost (fill `#67e8f9` to `#6366f1`, face `fwd`); frames 2 to 8 are the red ghost with dx `-6, 6, -6, 6, -3, 3, 0` and tail `(i - 2) % 2`; frame 9 is the red ghost with dx 0 and tail 0. The red ghost has the fill `#f43f5e`, opacity 0.5, the line `#fda4af`, the face `scared` and the ink `#fff1f2`
- [ ] The light variant of the `Problem` clip, for a light color scheme: the line is `#9f1239`, the ink of the scared face is `#1e1b4b`, and the eyes of the two normal frames get a stroke of `#1e1b4b` with width 4. The other three clips have no light variant
- [ ] `GhostClips.Rest(clip)` gives the rest frame: frame 0 of a loop clip and the last frame of the `Problem` clip
- [ ] Add a frame cache: the frames of the clip in use are drawn one time for each pixel size and theme, together with their `ToSni()` bytes; a picture swap draws and converts nothing. The cache holds at most two clips and drops a clip that is not in use
- [ ] Create `scripts/tray-ghost-refs.ts` (Bun). It holds a copy of the `tails` data and the `frame` function of `anim-2.ts` (do not import that file: it writes a page when it loads), pins the SHA-256 of those source lines of `anim-2.ts`, and stops when they changed. It renders the SVG of each distinct frame of the four clips and of the light variant at 64 pixels on a transparent background (`omitBackground: true`) with the Playwright that the repo already has, and writes one PNG for each into `native/tests/Dg.Tray.Tests/refs`. Add no dependency
- [ ] Check the reference PNG files in. They are test data and are not in the `dg` binary. Their total size is at most 60000 bytes
- [ ] Add a test that reads each reference PNG with `Png.cs`, premultiplies it, draws the same frame at 64 pixels with the rasterizer, and compares the channels: the mean absolute difference is at most 6.0 of 255, and no channel of a pixel differs by more than 96. After each frame passes, set the mean limit to two times the largest measured mean, rounded up to the next 0.5, and at most 6.0
- [ ] Add negative controls to that test. Each of these pairs must be over the mean limit or over the peak limit: the faces `left` and `right`; tail 0 and tail 1; dx -6 and dx 6; dy 2 and dy -2; the light and the dark variant of the red frame
- [ ] Stop and report when a frame cannot meet those two limits after the shapes are correct. The fallback is stored frames as palette and run-length bytes (about 100000 bytes raw), and it needs a decision of the main loop because of the size
- [ ] Add `native/tests/Dg.Tray.Tests/Render/ghost-frames.sha256`: the SHA-256 of the rasterizer output of each frame at 64 pixels. After the reference test passes, this file makes each later change of a pixel a test failure. The switch `DG_UPDATE_GOLDEN=1` writes this file and the golden files of the panel again; with no switch, a missing file fails the test. A PNG is written again only when its pixels changed
- [ ] Add a test helper that writes `ghost-sheet.png` into a temporary folder: the four states, dark and light, at 22, 26 and 64 pixels, on a dark and on a light bar color. The person sees it at `OPERATOR GATE 3`
- [ ] `GlyphData.bin` is an embedded resource of `Dg.Tray` (an `EmbeddedResource` with a `LogicalName` in `Dg.Tray.csproj`, as `Dg.Completion` has) and is at most 90000 bytes. A test pins its SHA-256. Add Roboto and Roboto Mono, with their license and with the version and the source that the script holds, to `THIRD_PARTY_NOTICES.md`
- [ ] Add to `Render/Glyphs.cs`: a code point outside the baked set draws as the `missing` box, an outline rectangle of the cap height, 0.6 em wide, with a 1-unit line; and a glyph cache from the face and the pixel size to the flattened outlines
- [ ] `Glyphs` cuts a text that is wider than its space and ends it with U+2026. Its text input is the type `CleanText`, which only `PlainText.Clean` makes, so raw text cannot reach it
- [ ] Create `Render/PanelTheme.cs` with the two color sets of the prototype. Dark: panel `#111111`, ink `#e8e8e8`, muted `#9a9a9a`, line `#e8e8e8`, accent `#00f0ff`, accent2 `#ff2bd6`, code `#000000`, at `#00f0ff`. Light: panel `#ffffff`, ink `#0a0a0a`, muted `#52525b`, line `#0a0a0a`, accent `#0891b2`, accent2 `#c026d3`, code `#f4f4f5`, at `#0e7490`
- [ ] Create `Render/PanelUi.cs`: the view state of the panel, a sealed record with the job whose log is open (or none) and its lines, the confirm step (none, stop, restart), the focused control (or none), the control under the pointer (or none), one message (or none) and the flag `SettingsNeedNative`. A control id is a line (`daemon`, a job name, `footer` or `confirm`) and a part (`name`, `start`, `stop`, `restart`, `board`, `settings`, `action` or `cancel`)
- [ ] When `PanelUi` holds a message, the header shows it in `accent2` in place of the state word, cut to the width of the header
- [ ] Create `Render/PanelLayout.cs` with `Build(TrayState, PanelUi, PanelTheme, int scale, PanelFrame? reuse)`. It returns a `PanelFrame`: the size in logical pixels, one pixel buffer (premultiplied ARGB32) and a hit map, a list of rectangles in logical pixels, each with its control id and with an `ATrayAction`, a `PanelUiEvent` (`ToggleLog(job)`, `AskConfirm(stop or restart)` or `Cancel`) or nothing. When `reuse` has a buffer of the right size, `Build` draws into it and allocates no pixel array
- [ ] Layout at scale 1, from the CSS: the panel is 340 wide with a 2-pixel border in `line` and a hard shadow of 6 pixels to the right and down in `accent`, so the buffer is 346 wide. No corner is round, and nothing is blurred
- [ ] Header: padding 10 and 12; the ghost at 28 pixels (the rest frame of the icon state); the brand word at 19 pixels with `Dee` in bold and `Gee` in light; under it the state word at 11 pixels, upper case, letter spacing 0.06 em, in `muted`: `RUNNING`, `STOPPED` or `DOES NOT ANSWER`, or `STARTING`, `STOPPING`, `RESTARTING` while busy; the three-icon group at the right; a 2-pixel border under the header. The height of the header comes from the CSS: the padding above and below the taller of the ghost and the two text lines
- [ ] Job line: 46 high with a 1-pixel border under it in `line` at 28 percent; a state dot of 10 by 10 at 12 from the left; the name at 14 pixels, as `PlainText.Clean` gives it; under it the state word at 11 pixels, upper case, in `muted`; the three-icon group at 12 from the right
- [ ] State dot: running is filled `accent`; waiting is hollow with a 2-pixel `accent` border; failed is filled `accent2`; stopped is filled `muted`
- [ ] Three-icon group: 100 by 30 with its outer 2-pixel border in `line`; three cells of 32 by 26, and the 2-pixel line between two cells is inside the right one of them (`box-sizing: border-box` in the CSS); the icons at 14 pixels from the path data of `IC.start`, `IC.stop` and `IC.restart` in `menu-2.ts`, with the arc of `IC.restart` written as cubic curves; an icon that does not apply is drawn at 28 percent opacity and has no action in the hit map
- [ ] Which icons apply: for a job, the `Allowed` flags of its `JobRow`. For DeeGee: off allows start; on allows stop and restart; problem allows stop and restart; busy allows none
- [ ] Body with no job lines: with DeeGee off the text `Start DeeGee to see your jobs.`; with a problem the text `Stop or restart DeeGee to get your jobs back.`; with DeeGee on and zero jobs the text `No jobs yet.`; each with padding 18 and 12, in `muted`
- [ ] Job lines show at most 12 jobs in this order: failed, running, waiting, stopped, and by name inside a group. When more jobs exist, one more line of 30 pixels shows `+N more` in `muted`
- [ ] Log block, under the job line whose name was pressed: background `code`, text `at`, Roboto Mono at 12 pixels with 18-pixel lines, padding 10 and 12, a 2-pixel border under it; it shows the lines that `ViewLog` returned, each cut to the width, or `No log lines yet.`
- [ ] Footer: a 2-pixel border above it and two equal buttons with a 2-pixel line between them, padding 10, text at 12 pixels, upper case, letter spacing 0.08 em: `OPEN BOARD` and `SETTINGS`. A dim button is drawn at 28 percent opacity, has no action, and shows its reason as a second line at 10 pixels
- [ ] Footer reasons: `Open board` is dim with `no agent session` when `BoardLive` is false. `Settings` is dim with `start DeeGee first` when the daemon is not on, and with `needs the native daemon` when `SettingsNeedNative` is set
- [ ] Confirm view, in place of the body and the footer: padding 14; the title in bold; the body text; two buttons with a 2-pixel border, padding 6 and 12, text at 12 pixels, upper case: the action button (`STOP DEEGEE` or `RESTART DEEGEE`, background `accent2`, black text) and `CANCEL`. The texts come from `ConfirmRule`
- [ ] Pointer and focus marks: the icon cell under the pointer has an `accent` background and a black icon, and the stop cell has `accent2`; a job name under the pointer is drawn in `at`; a footer button under the pointer has an `accent` background and black text; the focused control has a 3-pixel `accent2` outline drawn 3 pixels inside it
- [ ] Scale: the layout is in logical pixels, and the buffer is the logical size times the scale. A 2-pixel border is 4 device pixels at scale 2 and 6 at scale 3
- [ ] Create `Render/PanelController.cs`, a pure function from `PanelUi` and one input event to a new `PanelUi` and at most one `ATrayAction` or a dismiss. A press and a release of the pointer on the same control press it
- [ ] Keys in `PanelController`, by evdev key code, on a key press only (a release and a repeat of a held key do nothing): Tab 15 moves to the next control that is not dim, and to the one before while a Shift key (42 or 54) is down. The controller follows the press and the release of those two keys itself and reads no modifier state. Enter 28 and Space 57 press the focused control. Escape 1 closes the confirm view when it shows, else it dismisses the panel. Up 103 and Down 108 move to the control of the line above or below that is not dim and whose center is nearest in x; Left 105 and Right 106 move inside a line. Tab goes around from the last control to the first; an arrow key at an edge does nothing
- [ ] Focus order: the DeeGee icons, then for each job its name and its icons, then `Open board` and `Settings`. No control has the focus before the first key. In the confirm view the focus starts on `CANCEL`, and Tab moves between its two buttons
- [ ] A press on a job name that is closed gives `ViewLog(name)` and opens its log block; a press on the open name closes it with no action; one block at most is open. A press on stop or restart of DeeGee opens the confirm view. The action button of the confirm view gives `Stop` or `Restart` of the daemon with the `Confirm` kind that `ConfirmRule` gave for the state, and closes the view
- [ ] Create `Render/NativeMenu.cs` with `From(TrayState)`. It returns the tree for the system style, with a stable integer id for each item, as the Contracts items describe. It lists each job, with no limit of 12
- [ ] Write the golden files with the renderer itself: `golden/layout-<view>.json` (rectangles and hit targets) for the views on, off, problem, busy, confirm-stop, confirm-force-stop, log-open and thirteen-jobs; and `golden/panel-<view>-<theme>@<scale>.png` for on, off and problem in dark and light at scale 1, for on in dark at scales 2 and 3, in dark at scale 1 for confirm-stop, confirm-force-stop, log-open, a focused control, a hovered icon cell, a header message and a job name with a `missing` box, and in light at scale 1 for a focused control. Write the PNG files with `Png.cs`; add no package
- [ ] Add pixel probes whose expected values come from the CSS and not from the renderer, for each theme: the panel color, the border, the shadow at x 343, the four dot colors, a dim icon at 28 percent, the pointer color of an icon cell and of the stop cell, and the focus outline
- [ ] The golden PNG files need one acceptance by the person (`OPERATOR GATE 3` in `## PR Plan`). After it, each test compares bytes exactly. Name the two planned differences from the prototype page to the person there: a log line is cut and not wrapped, and a message shows in the header and not under the panel
- [ ] Do the size step of `## Size Ledger` and add the line of this slice to that section

#### Testing Criteria
##### Contracts
- [ ] Contract: `GhostClips` has exactly four clips with these values: `Running` 8 frames, loop, at the rate of the `Rate running:` line; `On` 8 frames, loop, at the rate of the `Rate on:` line; `Off` 1 frame, still; `Problem` 10 frames, 10 each second, one time
- [ ] Contract: the dx values of the `Running` clip are `-8, -5.657, 0, 5.657, 8, 5.657, 0, -5.657`, its tails are `0, 0, 1, 1, 0, 0, 1, 1`, and its dy values are `2, 2, -2, -2, 2, 2, -2, -2`
- [ ] Contract: the faces of the `On` clip are `left, left, left, shut, right, right, right, shut`
- [ ] Contract: frames 2 to 9 of the `Problem` clip have the fill `#f43f5e`, the opacity 0.5 and the line `#fda4af`; with the light variant the line is `#9f1239` and the ink is `#1e1b4b`
- [ ] Contract: `Rest` gives frame 0 for `Running`, frame 0 for `On` (the look-left frame), the one frame for `Off`, and frame 9 for `Problem`
- [ ] Contract: a `Pixmap` of a frame at size N has `Width` N, `Height` N and N times N pixels, and each pixel is premultiplied: no color channel is larger than the alpha channel
- [ ] Contract: for each reference PNG, the rasterizer output at 64 pixels has a mean absolute channel difference of at most the mean limit of the test (6.0 or less) and a largest channel difference of at most 96; each negative control pair is over one of the two limits
- [ ] Contract: two draws of the same frame at the same size give the same bytes, and the SHA-256 of each frame equals its line in `ghost-frames.sha256`
- [ ] Contract: the four specimens that the product code draws equal the copied specimen files byte for byte
- [ ] Contract: `ToSni()` of a pixmap with one pixel of pure red at alpha 128 gives 4 bytes in the order A, R, G, B, with the alpha kind of the `Pixmap alpha:` line
- [ ] Contract: the `Off` clip has one frame with the fill `#a6adc8` to `#7f849c`, the opacity 0.6 and the face `shut`
- [ ] Contract: `PanelTheme.Dark` and `PanelTheme.Light` hold the eight hex values of the Engineering item, and no other color is in the panel code but black `#000000` for text on `accent` and `accent2`
- [ ] Contract: for the state on with the four invented jobs at scale 1, the buffer is 346 wide; the panel rectangle is 340 wide at x 0; the first job line starts directly under the header border and is 46 high; each icon group is 100 by 30, and each icon cell is 32 by 26
- [ ] Contract: the hit map of that state holds, for the job `nightly-backup` (running): its name with `ToggleLog`, no target for start, `Stop(Job)` and `Restart(Job)`; for `mail-sync` (waiting): its name only; for `report-build` (stopped): its name and `Start(Job)`; for `feed-watch` (backoff): its name, `Stop(Job)` and `Restart(Job)`
- [ ] Contract: the hit map of the DeeGee line holds `Start(Daemon)` only when DeeGee is off, and the events `AskConfirm(stop)` and `AskConfirm(restart)` when it is on or in a problem; it never holds `Stop(Daemon)` or `Restart(Daemon)` outside the confirm view
- [ ] Contract: the confirm view holds exactly two targets, the confirmed action and `CANCEL`, and draws the title and the body of `ConfirmRule` for the state
- [ ] Contract: each action in each hit map of the golden views is one of: `Start`, `Stop`, `Restart`, `ViewLog`, `OpenBoard`, `OpenSettings`. No hit map holds another action
- [ ] Contract: `NativeMenu.From` for DeeGee on with the four jobs gives, in order: the disabled title `DeeGee is running`; one item for each job with the label `<name>: <state>` and a submenu of its allowed actions as the words `Start`, `Stop`, `Restart`, then `View log`; a separator; `Stop DeeGee` and `Restart DeeGee`; a separator; `Open board`; `Settings`
- [ ] Contract: in `NativeMenu`, `Stop DeeGee` has one child, `Stop now: jobs stop, agent sessions end`, and `Restart DeeGee` has one child, `Restart now: jobs stop, agent sessions end`. In the problem state the children are `Force stop now: kills DeeGee and each running job` and `Force restart now: kills DeeGee and each running job`
- [ ] Contract: in `NativeMenu`, the title is `DeeGee is stopped` or `DeeGee does not answer` for those states; with DeeGee off the tree has no job item and has `Start DeeGee`; `Open board` is disabled with the label `Open board (no agent session)` when `BoardLive` is false; `Settings` is disabled with the label `Settings (start DeeGee first)` when the daemon is not on
- [ ] Contract: the layout JSON of each golden view equals its file exactly, and the pixel buffer of each golden picture equals its PNG exactly
- [ ] Contract: `GlyphData.bin` has the pinned SHA-256 and is at most 90000 bytes
- [ ] Contract: each pixel probe has the value that the CSS gives for its theme
- [ ] Happy path: each frame draws at 20, 22, 26, 28, 32, 48, 56, 64, 84 and 128 pixels with no exception
- [ ] Happy path: pixel (0, 0) of each frame has alpha 0, and the center pixel of each frame with an opacity of 0.5 or more has an alpha above 0
- [ ] Happy path: the red hold frame at 64 pixels has, at one body pixel that is clear of the face and of the line (for example x 32, y 46), an alpha between 120 and 135 of 255, so the bar shows through it
- [ ] Happy path: for DeeGee on with the four invented jobs and no agent session, the first Tab goes to the stop icon of DeeGee, 12 Tab keys in all visit the 12 controls that are not dim one time each, and the 13th goes back to the stop icon of DeeGee
- [ ] Happy path: Enter on the focused stop icon of DeeGee opens the confirm view with the focus on `CANCEL`; Enter there closes the view with no action; Tab then Enter gives `Stop(Daemon, Regular)`
- [ ] Happy path: a press on the name `feed-watch` gives `ViewLog(feed-watch)` and opens its log block; a press on the name `mail-sync` closes that block and opens the other; a second press on `mail-sync` closes its block and gives no action
- [ ] Happy path: the same state at scale 2 gives a buffer of 692 pixels wide, and each rectangle of the hit map is unchanged in logical pixels
- [ ] Edge: a frame with dx -8 and a frame with dx 8 at 64 pixels both keep each body pixel inside the pixmap; no column 0 or column 63 pixel has an alpha above 128
- [ ] Edge: the cache returns the same `Pixmap` instance for a second request of the same clip, frame, size and theme, and draws again after the size changes
- [ ] Edge: a job name of 80 characters is cut and ends with U+2026, and no pixel of it is drawn inside the icon group
- [ ] Edge: a job name that holds U+4E2D draws one `missing` box for that character and the other characters as text
- [ ] Edge: with 13 jobs the panel shows 12 job lines and the line `+1 more`; with 12 jobs it shows no such line
- [ ] Edge: the order of 5 jobs in the states stopped, waiting, running, failed, failed is: the two failed jobs by name, then running, waiting, stopped
- [ ] Edge: while busy is `Stopping`, each icon of the DeeGee line is dim, the state word is `STOPPING`, and the hit map holds no daemon action
- [ ] Edge: Escape with the confirm view open closes only the view; a second Escape gives the dismiss
- [ ] Edge: a pointer press on one icon and a release on another gives no action
- [ ] Edge: Down on the stop icon of one job moves the focus to the control of the next line that is not dim and nearest in x: its stop icon, else its nearest icon, else its name
- [ ] Edge: Shift down (key 42), Tab, Shift up, Tab moves the focus one control back and then one forward; a Tab key that is held and repeats moves the focus one time
- [ ] Edge: Down on a control of the last line and Up on a control of the first line change nothing; Tab on the last control goes to the first
- [ ] Edge: a job name that holds `ESC [ 31 m` and U+202E draws as its cleaned text, and its hit map target keeps the exact name
- [ ] Edge: the sum of the widths of the two footer buttons and the line between them is 336, the inner width of the panel
- [ ] Edge: a `PanelUi` with the message `connect refused` draws those words in `accent2` in the header, and no state word
- [ ] Error: a pixel size of 0 or of more than 512 throws `ArgumentOutOfRangeException`; the callers never pass one
- [ ] Error: a log line that holds `ESC [ 31 m` and U+202E reaches the renderer only in its cleaned form; a test gives the raw line to `ViewLog` and finds no `missing` box from a control character in the picture
- [ ] Error: `Build` with a scale of 0 or of more than 3 throws `ArgumentOutOfRangeException`
- [ ] Performance: one frame at 64 pixels draws in at most 2 ms, as the median of 50 runs on the CI runner. This guards against a regression only: the tests run with JIT and the product with AOT
- [ ] Performance: with a warm cache, 1000 requests for frames of the `Running` clip allocate no pixel buffer (`AllocationProbe` of `native/tests/Shared`)
- [ ] Performance: with a warm glyph cache, `PanelLayout.Build` for 12 jobs at scale 2 takes at most 16 ms, as the median of 50 runs on the CI runner
- [ ] Performance: a second `Build` that gets the frame of the first as `reuse` allocates no pixel array
- [ ] Security: the rasterizer and the frame code read no file and no environment variable; the test project proves it with a source scan for `File.`, `Environment.` and `DllImport` under `Render`
- [ ] Security: the panel and the menu code hold no action for an approval, a grant, a secret, `job add` or `job enable`; a scan of the type names, the member names and the action names of `Render` and `Model` for the words `approve`, `grant`, `unmask`, `secret` and `enable` finds no match. The text table of `ConfirmRule` is not in the scan

#### Acceptance Criteria
- [ ] Given the approved prototype page of variant E, when a person compares the 64-pixel pictures of the four states with the page, then the swimming ghost, the looking ghost, the gray sleeping ghost and the red scared ghost are the same shapes and colors
- [ ] Given a light color scheme, when the problem ghost draws, then its lines are the darker ones of the prototype
- [ ] Given reduced motion, when a caller asks for the rest frame of each state, then it gets swim frame 1, the look-left frame, the asleep frame and the red hold frame
- [ ] Given the frames are cached, when a fake clock plays the `Running` clip for 3600 seconds, then a draw counter shows that the rasterizer drew each frame only one time
- [ ] Given the golden pictures of the views on, off and problem in dark and in light, when the person puts them beside `.agents/prototype/ghost-menu/accepted/desktop-dark.png` and `desktop-light.png`, then the person accepts them as the approved design (`OPERATOR GATE 3`)
- [ ] Given DeeGee is on, when a person looks at the panel, then each job has its name, its state and three icons, and the icons that do not apply are dim
- [ ] Given the pointer is not used, when a person presses Tab, the arrow keys, Enter and Escape, then each control that is not dim can be reached and pressed, and the focused control has a visible outline
- [ ] Given a press on stop of DeeGee, when the confirm view shows, then it says that running jobs stop and agent sessions end, it does not name DG Phone, and the focus is on `CANCEL`
- [ ] Given no agent session is live, when the panel draws, then `OPEN BOARD` is dim and the words `no agent session` show under it
- [ ] Given the system style, when the menu tree is built for the same state, then it offers the same actions as words, and a stop of DeeGee needs a second menu step
- [ ] Given a scale of 2, when the panel draws, then its borders are 4 device pixels wide and its text has twice the pixel height

### Slice 5 — linux-icon-menu

#### Engineering
- [ ] This slice starts pull request 3. Stop and report when pull request 2 is not merged into the base, or when the line `Gap release:` of `## Build Inputs` holds no release tag that `git tag --contains <merge commit of pull request 1>` lists
- [ ] Read these lines of `## Spike Results` before the first change and make none of their choices again: `D-Bus client:`, `Lock:`, `Icon size:`, `Rate running:`, `Rate on:`, `Pixmap alpha:`, `ItemIsMenu:`, `Desktop prefs source:`
- [ ] Create `Host/ITrayHost.cs` and `Host/HostEvent.cs` as `## Code Structure` says: `SetIcon(Pixmap)`, `ShowPanel(PanelFrame, Anchor)`, `HidePanel()`, `SetSystemMenu(NativeMenu)`, `OpenUrl(string)` and an async stream of `HostEvent` (`Activate(x, y, output)`, `ContextMenu`, `MenuItem(id)`, `Pointer`, `Key`, `Dismissed`, `ScaleChanged`, `Quit`). Add one member that the rule for characters outside Latin-1 needs: `SetToolTip(title, text)`
- [ ] Create the StatusNotifierItem under `Linux/Sni` with the selected D-Bus client: the bus name `org.kde.StatusNotifierItem-<pid>-1`, the object path `/StatusNotifierItem`, and the properties `Category` = `ApplicationStatus`, `Id` = `dg-tray`, `Title` = `DeeGee`, `Status` = `Active`, `ItemIsMenu`, `Menu` = `/MenuBar`, `ToolTip` (signature `(sa(iiay)ss)`), and the icon as `IconPixmap` with the bytes of `Pixmap.ToSni()`
- [ ] `Status` is `Active` in each state. The item never reports `Passive` or `NeedsAttention`: a bar hides a passive item, and the picture alone shows the state
- [ ] Register the item with `org.kde.StatusNotifierWatcher`. When no program owns that name, stay alive, wait for `NameOwnerChanged`, and register then. When the owner changes (the bar restarted), register again within 2 seconds
- [ ] Serve the DBusMenu at `/MenuBar` (`com.canonical.dbusmenu`) from the `NativeMenu` tree: `GetLayout`, `GetGroupProperties`, `GetProperty`, `Event`, `EventGroup`, `AboutToShow`, `AboutToShowGroup`, the properties `Version` 3, `Status` `normal` and `TextDirection` `ltr`, and the signal `LayoutUpdated` with a revision that rises by 1 for each change of the tree. An item with children has the property `children-display` with the value `submenu`
- [ ] An `Event` of the kind `clicked` on an item id becomes `HostEvent.MenuItem(id)`. `TrayApp` maps the id to the action of that item and runs it. The child of `Stop DeeGee` and of `Restart DeeGee` is the confirmed action. An id that is not in the tree is ignored
- [ ] In this slice the tray always uses the system style: `ItemIsMenu` is true and `Activate` does nothing. The panel slice adds the DeeGee style
- [ ] `View log` in the system style opens the log file of the job with the default program of the desktop, through `OpenUrl`
- [ ] `OpenUrl` opens only two kinds of target: a URL that starts with `http://127.0.0.1:<port>/` with the daemon port of the last poll, and a file path that is inside the dg log folder after full path resolution. It starts `xdg-open` with an argument list and no shell, gives it no variable whose name starts with `DG_`, and waits for its exit so that no dead process stays. It refuses each other target and writes one log line that does not hold the target
- [ ] Create `TrayApp.cs`, the one loop: poll timer, state reduce, action dispatch, redraw and animation tick. It takes `ITrayHost`, `DaemonPoll`, `ActionRunner`, `TimeProvider` and the desktop preferences as inputs, so a test runs it with a fake host and a fake clock
- [ ] Poll rate: each 5 seconds; each 2 seconds while a panel or a menu is open; one poll at once after each action ends. A menu is open from the DBusMenu event `opened` (or from `AboutToShow`) to the event `closed`, or for 30 seconds when no `closed` comes
- [ ] Animation: `TrayApp` plays the clip of the icon state at the rate of the clip. On a change to the problem state it plays the `Problem` clip one time and holds the last frame. A state with a still picture (off, the held problem frame, a clip whose rate is 0, each state of a still ghost) has no animation timer
- [ ] Create `Linux/Desktop/DesktopPrefs.cs`: it reads the keys `color-scheme` and `reduced-motion` of the namespace `org.freedesktop.appearance` from `org.freedesktop.portal.Settings` and follows its `SettingChanged` signal. With no answer in 500 ms, with a key that the portal does not have, or with the line `Desktop prefs source: none`, the value is dark and full motion
- [ ] The ghost is still when one of these is true: `tray.motion` is `still`; the desktop asks for reduced motion; the CPU guard fired. `TrayApp` then shows the rest frame of the state and sends no picture while the state stays the same. With a light color scheme it uses the light variant of the `Problem` clip
- [ ] CPU guard: while a clip loops, `TrayApp` reads the CPU time of its own process over each 5 minutes, through a seam. When the average is over the tray part of the CPU budget of `## Scope` for that state, the ghost is still until the tray starts again, and the log gets the one line `tray: motion off, CPU <percent>`. The guard does not see the bar or the compositor; the spike measured those
- [ ] Tooltip: the title `DeeGee`; the text is the state sentence (`DeeGee is running`, `is stopped` or `does not answer`) and one line `<name>: <state>` for each job, cleaned, at most 12 lines and then `+N more`. Characters outside Latin-1 are kept here
- [ ] `dg tray` on Linux: with no `DBUS_SESSION_BUS_ADDRESS` and a socket `bus` in `XDG_RUNTIME_DIR`, it connects to that socket. With no session bus at all it prints `dg tray: no desktop session found.` to stderr and exits 1. Else it takes the lock and runs `TrayApp` with the Linux host. On Windows and macOS the text and the code 3 of the tray-core slice stay
- [ ] On SIGTERM, SIGINT and the end of the session bus connection, the tray removes its item, frees the lock and exits 0
- [ ] When the daemon stops, restarts or does not answer, the tray stays alive and shows the new state after the next poll. No daemon state ends the tray
- [ ] Update: on each poll, read the version folder that the link `<DataDir>/bin/current` names and compare it with the version of the running program. When they differ for two polls in a row, no panel or menu is open and no action runs, the tray removes its item, closes the bus connection, frees the lock, and replaces itself with `<DataDir>/bin/current/dg` and the same arguments (`exec`, same pid). It never starts the path of the running program again: that file can be deleted. The new program registers the item again and writes the log line `tray: now <version>`
- [ ] The tray writes its log to `tray.log` in the dg log folder: one line for each state change, each action with its result, and each error. No line holds the owner token, a page code or the part of a URL after `#`. Move `LogRotation` from `native/src/Dg.Daemon/Services` to `native/src/Dg.Core/Files` with its tests; its one caller, `Jobs/JobInterpreter.cs`, changes only its `using` lines. Call `RotateIfLarge` for `tray.log` when the tray starts and before a write, with a limit of 5000000 bytes, the value that the service logs have
- [ ] Add the case `tray-idle` to `scripts/native-ram-budget.ts` and the entry `tray-idle` with `peakRssBytes` 20000000 to `native/budgets/native-ram-linux-x64.json`. The case starts `dg tray` on a private bus with a fake watcher and a fake daemon that reports one running job, waits 30 seconds, and reads the peak RSS
- [ ] Stop and report to the person when the `tray-idle` peak RSS is more than 20000000 bytes. Do not raise that entry
- [ ] The D-Bus tests start their own `dbus-daemon --session --print-address --nofork` in a temporary folder. When the program is absent, the test fails with `dbus-daemon is needed for the tray tests`; it is not skipped. Add the package of `dbus-daemon` to the packages that the native test job of the CI workflow installs
- [ ] When the `D-Bus client:` line is `tmds`, add the package to `native/Directory.Packages.props` and `Dg.Tray.csproj`, and its license to `THIRD_PARTY_NOTICES.md`
- [ ] Do the size step of `## Size Ledger` and add the line of this slice to that section

#### Testing Criteria
##### Contracts
- [ ] Contract: on a private bus with a fake watcher, the item has the properties `Category` `ApplicationStatus`, `Id` `dg-tray`, `Title` `DeeGee`, `Status` `Active`, `ItemIsMenu` true and `Menu` `/MenuBar`, and the fake watcher got `RegisterStatusNotifierItem` one time
- [ ] Contract: in each of the four icon states and during each clip, a read of `Status` gives `Active`
- [ ] Contract: with a fake clock and the state jobs running, the host gets `SetIcon` calls at the rate of the `Rate running:` line, each with the next frame of the `Running` clip; with the state on it gets them at the rate of the `Rate on:` line
- [ ] Contract: on a change to the problem state, the host gets the 10 frames of the `Problem` clip over 1 second and then no `SetIcon` call for the next 60 seconds
- [ ] Contract: with the state off, and in each state with reduced motion of the desktop or with `tray.motion` `still`, the host gets one `SetIcon` call with the rest frame and no other call for the next 60 seconds, and `TrayApp` holds no animation timer
- [ ] Contract: `tray.motion` changes from `still` to `full` in the config file; after one poll the clip of the state plays again
- [ ] Contract: with a CPU reader that reports 0.9 percent for 5 minutes in the state jobs running, the next picture is the rest frame, no other picture follows, and `tray.log` holds one line that starts with `tray: motion off`; a reader that reports 0.2 percent changes nothing
- [ ] Contract: the `IconPixmap` bytes of the red hold frame on the bus equal `Pixmap.ToSni()` of that frame
- [ ] Contract: with a light color scheme the frames of the problem state are those of the light variant; with a dark scheme, or with no answer from the source, they are the dark ones
- [ ] Contract: `GetLayout(0, -1, [])` on the private bus returns the tree of `NativeMenu.From` for the current state: the same labels, the same order, `enabled` false for each disabled item, and `children-display` `submenu` for each item with children
- [ ] Contract: an `Event` `clicked` on the id of `Stop now: jobs stop, agent sessions end` runs `Stop(Daemon)` as confirmed; an `Event` on the id of `Stop DeeGee` itself runs nothing
- [ ] Contract: `LayoutUpdated` is sent one time, with the revision raised by 1, when a job changes from running to stopped; it is not sent when a poll changes nothing
- [ ] Contract: with the fake clock, the poll runs each 5 seconds, each 2 seconds from the event `opened` to the event `closed` (or for 30 seconds with no `closed`), and one time directly after an action ends
- [ ] Contract: `OpenUrl` starts `xdg-open` for `http://127.0.0.1:<daemon port>/settings#code=x` and for a file in the log folder, and starts nothing for `https://example.org/`, for `http://127.0.0.1:<other port>/`, for a path outside the log folder, for a path that leaves the log folder through `..` or a symlink, and for a text that starts with `-`
- [ ] Contract: `dg tray` with no session bus prints `dg tray: no desktop session found.` and exits 1, and the lock file is free; with no `DBUS_SESSION_BUS_ADDRESS` and a socket `bus` in `XDG_RUNTIME_DIR`, it connects to that socket
- [ ] Contract: the `tray-idle` case reports a peak RSS of at most 20000000 bytes
- [ ] Happy path: the tray starts on a private bus that has no watcher, a fake watcher appears 3 seconds later, and the item is registered within 2 seconds after that
- [ ] Happy path: the fake watcher leaves the bus and a new one takes the name; the item is registered with the new one within 2 seconds, and the tray process is the same pid
- [ ] Happy path: the fake daemon stops answering and its pid file is removed; after one poll the icon is the off frame; the fake daemon comes back; after one poll the icon is the on clip; the tray process is the same pid all the time
- [ ] Happy path: the tooltip of the state on with the four invented jobs is the title `DeeGee` and five lines: `DeeGee is running`, then one line for each job
- [ ] Happy path: SIGTERM ends the tray with exit code 0 within 2 seconds, the item is gone from the bus, and a new `dg tray` can take the lock
- [ ] Edge: the seam for the self-replace is called one time when the fake layout names a newer program for two polls in a row; it is not called after one such poll, while a menu is open, or while an action runs
- [ ] Edge: after the self-replace on a real temporary layout with two copies of the program, the lock file names the same pid and the new version, also when the folder of the old version was deleted before the replace; the fake watcher got `RegisterStatusNotifierItem` two times in all
- [ ] Edge: a tooltip for 15 jobs has 12 job lines and the line `+3 more`
- [ ] Edge: `Activate` while `ItemIsMenu` is true changes nothing and opens nothing
- [ ] Edge: a `tray.log` of more than 5000000 bytes becomes `tray.log.1`, and the next line goes into an empty `tray.log`
- [ ] Edge: 100 `OpenUrl` calls leave no child process
- [ ] Edge: a job name with U+4E2D shows that character in the tooltip text and in the menu label
- [ ] Edge: the reduced-motion setting changes to on while the swim plays; the next picture is the rest frame, and no other picture follows
- [ ] Error: the session bus connection ends; the tray exits 0 within 2 seconds and frees the lock
- [ ] Error: an `Event` with an unknown id, a wrong signature or the kind `hovered` changes nothing and runs no action
- [ ] Error: a refused action (`Refused(NoSession)`) writes one log line and shows no error dialog
- [ ] Performance: with the state off, the fake clock shows one pending timer (the poll) and no other wake-up
- [ ] Security: after 20 polls, each action kind and one `OpenSettings` with a test code, `tray.log` holds neither the test owner token nor the test code, and no argument of `xdg-open`
- [ ] Security: the item exports no method and no property that takes a job name, a URL or a command from the bus; the only inputs from the bus are item ids and click positions

#### Acceptance Criteria
- [ ] Given a Linux desktop with a bar that hosts tray items, when a person runs `dg tray`, then the ghost shows in the bar within 2 seconds
- [ ] Given a job is running, when a person looks at the ghost, then its tail swims; given no job is running and DeeGee is on, then it looks left and right; given DeeGee is stopped, then it is gray and still; given DeeGee does not answer, then it turns red, shakes one time and holds
- [ ] Given the desktop asks for less motion, or the switch `Keep the ghost still` is on, when the state is jobs running, then the ghost is a still picture
- [ ] Given a click on the ghost, when the bar draws the menu, then the person can start, stop and restart DeeGee and each job with words, and a stop of DeeGee needs a second menu step that says that jobs stop and agent sessions end
- [ ] Given the person restarts the daemon or the bar, when it comes back, then the ghost is still there and shows the right state, and it is the same process
- [ ] Given `dg update` installed a newer version, when at most two polls passed and no menu is open, then the running ghost is the new version and the bar shows it with no gap of more than 2 seconds
- [ ] Given the menu of the tray, when a reviewer reads each item, then no item approves, grants or unmasks a thing for an agent
- [ ] Given the `tray-idle` line of this slice, when the main loop reads it, then the memory is inside its limit, or the work stopped

### Slice 6 — linux-panel

#### Engineering
- [ ] Read these lines of `## Spike Results` before the first change and make none of their choices again: `Activate coords:`, `Panel anchor:`, `Close method:`, `Click passes through:`, `Keyboard before click:`, `Layer:`, `Buffer scale:`, `ItemIsMenu:`
- [ ] Create the Wayland client under `Linux/Wayland` as managed wire code on the Unix socket of the compositor, with the libc calls `sendmsg`, `recvmsg`, `memfd_create`, `ftruncate`, `mmap`, `munmap` and `close` in the one file `Linux/Native/WaylandLibc.cs`, in the style of `Dg.Core/Process/Posix.cs`. Start from the client of `native/spikes/tray-wayland` on the branch `spike/taskbar_ghost`. Use no `libwayland-client`, no `libxkbcommon` and no new package
- [ ] The client binds `wl_compositor`, `wl_shm`, `wl_seat`, `wl_output` and `zwlr_layer_shell_v1`, and connects only when the panel must show for the first time. It keeps the connection while the tray runs
- [ ] Effective style: the DeeGee style when `tray.style` is `dg`, `XDG_SESSION_TYPE` is not `x11`, a compositor socket is found (`WAYLAND_DISPLAY`, or with no such variable the first `wayland-*` socket in `XDG_RUNTIME_DIR`), the connection works and the compositor offers `zwlr_layer_shell_v1`; the system style in each other case. A libc call that fails counts as a connection that does not work. When the setting is `dg` and the effective style is `system`, write one log line with the reason, one time for each start
- [ ] Set `ItemIsMenu` to false for the DeeGee style and to true for the system style. When a poll finds a new effective style, apply it in the way that the `ItemIsMenu:` line names (a property change, or a new registration), inside that poll. After the change the watcher holds exactly one item of the tray
- [ ] On `Activate(x, y)` with the DeeGee style and no panel open: build the frame with `PanelLayout`, create the layer surface on the layer that the `Layer:` line names, and place it as the `Panel anchor:` line says. Commit the surface with no buffer first, wait for `configure`, send `ack_configure`, and only then attach the buffer and commit
- [ ] Placement: the panel is on the output that holds the click point. With `Activate coords:` `zero`, or when no output holds the point, it is on the first output. With the anchor `hint`, the horizontal center of the panel is at the click point. The margin is limited so that the whole panel with its shadow is inside the output
- [ ] On `Activate` while the panel is open, close the panel. With the close method `backdrop`, a click on the ghost reaches the backdrop and closes the panel in the same way
- [ ] Close the panel on a click outside it in the way that the `Close method:` line names, on Escape when no confirm view shows, and after `OpenBoard` or `OpenSettings` returned `Done`. With the close method `focus`, the loss of keyboard focus closes the confirm view and the panel. A job action and a daemon action keep the panel open
- [ ] When an action returns `Failed`, put its cleaned message into `PanelUi` for 10 seconds or until the next action. When it returns `Refused`, put the reason into it as words: `no agent session`, `start DeeGee first` or `needs the native daemon`; `Refused(NoNativeDaemon)` also sets `SettingsNeedNative`
- [ ] A right click on the ghost opens the DBusMenu of the bar in both styles; the menu stays served at `/MenuBar` at all times
- [ ] Give each pointer event (enter, motion, button, leave) in logical surface coordinates and each key event to `PanelController`. Build and commit a new frame only when `PanelUi` or `TrayState` changed, and at most one frame for each frame callback of the compositor. The panel has no animation and no timer but the poll. Scroll, touch, the cursor shape and a second seat are not handled
- [ ] Keys: give each key press and each key release with its evdev key code to `PanelController`. Read no keymap and no modifier state, and do not repeat a held key. Ask for keyboard focus in the mode that the `Keyboard before click:` line names
- [ ] Scale: the buffer scale is the integer scale of the output of the panel; when the compositor gives a preferred scale that is not an integer, round it up. Build the frame at that scale, limited to 3. On a scale change while the panel is open, build it again
- [ ] The theme of the panel comes from `DesktopPrefs`. On a change while the panel is open, draw it again
- [ ] While the panel is open, poll each 2 seconds and draw again when the state changed. When a job that has its log block open gets new lines, the block shows them after the next poll
- [ ] The panel is never taller than the output minus 48 logical pixels. The limit of 12 jobs keeps it at 700 or less; when an output is shorter, show fewer job lines and raise the number of the `+N more` line
- [ ] When the panel closes, destroy the surface and the buffer pool within 5 seconds, so that the idle memory is the `tray-idle` value again
- [ ] When the compositor connection ends, close the panel, use the system style, and try the connection again at the next `Activate`. The tray does not exit
- [ ] Copy the fake compositor of `native/spikes/tray-wayland/Fake` from the spike branch into the test project and extend it: it runs on a socket pair inside the test process, sends the globals, `configure`, pointer and key events, and records each request. The tests need no display
- [ ] Run the `tray-idle` case again after this slice, with one open and close of the panel at scale 3 before the measure, and stop and report to the person when its peak RSS is more than 20000000 bytes
- [ ] Do the size step of `## Size Ledger` and add the line of this slice to that section

#### Testing Criteria
##### Contracts
- [ ] Contract: with `tray.style` `dg` and a fake compositor that offers `zwlr_layer_shell_v1`, `ItemIsMenu` is false, and `Activate(900, 10)` makes the client send `get_layer_surface`, `set_size` with 346 and the frame height, `set_anchor`, `set_margin`, and a `commit` with a buffer of 346 times the height times 4 bytes at scale 1
- [ ] Contract: with `tray.style` `system`, `ItemIsMenu` is true and `Activate` sends no request to the fake compositor
- [ ] Contract: with `tray.style` `dg` and each of these conditions, the effective style is `system` and `ItemIsMenu` is true: no compositor socket is found; the fake compositor offers no `zwlr_layer_shell_v1`; the socket of `WAYLAND_DISPLAY` does not exist; `XDG_SESSION_TYPE` is `x11`
- [ ] Contract: with no `WAYLAND_DISPLAY`, a socket `wayland-1` in `XDG_RUNTIME_DIR` and a fake compositor that offers `zwlr_layer_shell_v1`, the effective style is `dg`
- [ ] Contract: the style setting changes from `dg` to `system` in the config file; after one poll `ItemIsMenu` is true; it changes back, and after one poll it is false. The tray process is the same pid, and the fake watcher holds exactly one item after each change
- [ ] Contract: with the anchor `hint`, an output 1920 wide and a click at x 1900, the right edge of the panel with its shadow is at 1920 or less; with a click at x 10, its left edge is at 0 or more
- [ ] Contract: a pointer press and release at the center of the stop cell of the job `nightly-backup` sends `POST /jobs/nightly-backup/stop` to the fake daemon one time, and the panel stays open
- [ ] Contract: the key codes 15, 15, 28 on a new panel with DeeGee on move the focus to the stop icon of DeeGee, then to its restart icon, and then open the confirm view for restart; key code 1 closes the view; key code 1 one more time closes the panel
- [ ] Contract: on an output of scale 2 the buffer is 692 wide and the client sends `set_buffer_scale` with 2
- [ ] Contract: a second `Activate` while the panel is open destroys the surface, and no surface exists after it
- [ ] Happy path: a press on `OPEN BOARD` with one live session opens the board URL through `OpenUrl` and closes the panel
- [ ] Happy path: a press on stop of DeeGee, then on the action button of the confirm view, calls the stop delegate one time; the header shows `STOPPING` in the next frame; after the fake daemon is gone and one poll passed, the panel shows the off view
- [ ] Happy path: a press on the name `feed-watch` shows its last 8 log lines in the next frame
- [ ] Happy path: the color scheme changes to light while the panel is open; the next frame uses the light theme
- [ ] Edge: with the close method of the spike, the event that the method uses (focus loss, or a press on the backdrop) closes the panel within one frame
- [ ] Edge: 100 pointer motion events inside one cell produce one new frame, not 100
- [ ] Edge: with 13 jobs and an output 600 high, the panel is at most 552 high and its last line says how many jobs are not shown
- [ ] Edge: the output of the panel is removed while the panel is open; the panel closes and the tray stays alive
- [ ] Edge: a right click (`ContextMenu`) with the DeeGee style opens no panel; `GetLayout` still returns the full menu
- [ ] Edge: a Tab key that is held (one press, repeat events, one release) moves the focus one time
- [ ] Edge: an output is removed while the panel is closed; the next `Activate` opens the panel on the first output
- [ ] Error: the fake compositor closes the socket while the panel is open; the tray stays alive, `ItemIsMenu` becomes true after one poll, and the next `Activate` tries the connection again
- [ ] Error: the fake compositor sends a `configure` with a size of 0 by 0; the client acknowledges it and keeps its own size
- [ ] Error: the fake compositor sends `configure` 200 ms after the first commit; the client attaches no buffer before its `ack_configure`
- [ ] Error: an action that fails (`Failed` with a message) shows the cleaned message in the header line in `accent2` until the next action or 10 seconds, and the panel stays open
- [ ] Performance: the time from `Activate` to the first `commit` with a buffer is at most 150 ms on the CI runner against the fake compositor, as the median of 20 runs, at scale 1 and at scale 3
- [ ] Performance: 5 seconds after the panel closed, the process holds no shared-memory pool (the fake compositor saw `destroy` for the pool and the surface)
- [ ] Security: the panel takes input only from the pointer and the keyboard of its own surface; no file, no environment variable and no bus call can press a control
- [ ] Security: the libc calls of `Linux/Native/WaylandLibc.cs` are exactly `sendmsg`, `recvmsg`, `memfd_create`, `ftruncate`, `mmap`, `munmap` and `close`, and a source scan finds no other import under `Linux/Wayland`

#### Acceptance Criteria
- [ ] Given the reference desktop and the default settings, when the person clicks the ghost, then the DeeGee panel of the approved design opens under the bar near the ghost in less than half a second
- [ ] Given the panel is open, when the person clicks anywhere outside it or presses Escape, then it closes
- [ ] Given the panel is open, when the person uses only the keyboard, then each control that is not dim can be reached and pressed, and the focused control has a visible outline
- [ ] Given a screen with scale 2, when the panel opens, then its lines and its text are sharp, not scaled up from a small picture
- [ ] Given a desktop with a light color scheme, when the panel opens, then it uses the light colors of the approved design
- [ ] Given a desktop where `dg` cannot show its own panel (GNOME, an X11 session), when the person clicks the ghost, then the system menu of the bar opens, whatever the style setting says
- [ ] Given the person sets the style to `system` on the settings page, when at most 5 seconds passed, then a click on the ghost opens the system menu, with no restart of the ghost
- [ ] Given a right click on the ghost, when the bar supports it, then the system menu opens in both styles

### Slice 7 — settings-api

#### Engineering
- [ ] The first part of this slice is the login unit of the ghost; the second part is the settings API
- [ ] Add a small table `LoginUnits` with `Daemon` (`dg-daemon`) and `Tray` (`dg-tray`). `LoginUnit` (`Location`, `Payload`, `WriteFile`, `Installed`) takes the unit as a parameter with the default `Daemon`, so that no existing call site changes. `AutostartVerb.InstallAsync` stays as it is: it holds the linger step, the WSL task and the daemon start, and the tray must run none of them
- [ ] Create `native/src/Dg.Daemon/Commands/TrayLoginUnit.cs` with `Install`, `Remove` and `Status` for the unit `Tray`. It uses `LoginUnit`, `AutostartCommands` and `IAutostartRunner`, and nothing of `AutostartVerb.InstallAsync`
- [ ] Add one init property `Graphical` (bool, default false) to `AutostartSpec`
- [ ] Render a spec with `Graphical` true in `AutostartUnits`, for systemd only: `After=graphical-session.target`, `PartOf=graphical-session.target`, `StartLimitIntervalSec=300` and `StartLimitBurst=5` in `[Unit]`; `KillMode=process` in `[Service]`; and `WantedBy=graphical-session.target` in place of `WantedBy=default.target`. The launchd text and the Windows task text do not change
- [ ] The tray spec: name `dg-tray`; the argument list is the `dg` program path that the daemon spec uses, then the word `tray`; `Graphical` true; `RestartPreventExitStatus` holds 3. The systemd text holds no log path: the tray writes `tray.log` itself, and the output of the unit goes to the journal
- [ ] Add the description `DeeGee taskbar ghost` for the name `dg-tray` where `AutostartUnits` describes a unit
- [ ] Add to `AutostartCommands`, for systemd only: `Disable(name)` and `Enable(name)`, which are `systemctl --user disable <unit>` and `enable <unit>` with no `--now`, so they turn the login start off and on and never stop or start the unit; and `IsEnabled(name)` and `IsActive(name)`, which are `systemctl --user is-enabled <unit>` and `is-active <unit>`, where exit code 0 is yes and each other answer is no. Add no launchd form and no Windows form
- [ ] Create `native/src/Dg.Tray/TrayAutostartCommand.cs` and add it to `CompositionRoot.Commands()`: `dg tray autostart install`, `remove` and `status [--json]`. It calls the login unit delegates of `TraySeams`, and `TrayWiring.cs` now builds them from `TrayLoginUnit`
- [ ] `install` on systemd writes the unit file, reloads the manager, and runs `enable --now` for `dg-tray.service`, so the ghost starts at once. `remove` runs `disable --now`, deletes the unit file and reloads the manager, so the ghost stops at once
- [ ] `install` refuses and writes no file, with the text of its Contracts item, for the first of these that is true: the system is Windows or macOS; `WSL_DISTRO_NAME` is set; the user manager of systemd does not answer; `systemctl --user is-active graphical-session.target` does not say `active`. It reads no desktop variable: the daemon that calls it for the settings page has none
- [ ] `status --json` prints one line: `{"unit":"dg-tray","kind":"systemd","installed":true,"enabled":true,"active":true}`. `installed` is the unit file, `enabled` is `IsEnabled` and `active` is `IsActive`. `status` with no flag prints the same facts as one sentence, and says that `active` is about the unit: a ghost that a person started by hand is not in it
- [ ] Add the words `autostart`, `install`, `remove` and `status` under `tray` to the completion data, and write each generated file again with its own generator, on top of the output of the tray-core slice. A change outside the `tray autostart` words is an error
- [ ] Each test uses a fake `IAutostartRunner` and a temporary unit folder. No test calls `systemctl`, `launchctl` or `schtasks`. The contracts of `install`, `remove` and `status` are tests of `Dg.Daemon.Tests`, where `IAutostartRunner` is; `Dg.Tray.Tests` has the argument and exit code tests of the command
- [ ] This slice adds the first code that writes `[tray]`. Stop and report when the line `Gap release:` of `## Build Inputs` holds no release tag that `git tag --contains <merge commit of pull request 1>` lists
- [ ] Remove `tray.style` and `tray.motion` from the list of held keys of `dg config set` in both runtimes, so that `dg config set tray.style system` and `dg config set tray.motion still` write the keys. In the two rows of `docs/config.md`, put this in place of the sentence about `dg config set does not write it`: `Set it on the settings page or with dg config set. The taskbar ghost reads it at its next poll.`
- [ ] Move `Update`, `Place` and the retry loop (`Tries`) of `native/src/Dg.Config/ConfigSetCommand.cs` into a new `native/src/Dg.Core/Config/ConfigEdit.cs`. `ConfigSetCommand` calls it. No text and no exit code of `dg config set` changes, and the existing tests pass with no edit
- [ ] Create `native/src/Dg.Daemon/Settings/SettingsKeys.cs`: a frozen list of exactly four keys that the page can write, each with its kind: `tray.style` (a config value, `dg` or `system`), `tray.motion` (a config value, `full` or `still`), `tray.autostart` (a login unit action, boolean) and `daemon.autostart` (a login unit action, boolean). It is not a general config writer
- [ ] Create `native/src/Dg.Daemon/Settings/SettingsState.cs`. It builds the state body of the Contracts item: the dg version, the tray style, the tray motion, the two login switches as `on`, `off` or `unavailable`, and the read-only values `pw.mode` and `pw.phi_sites`. A login switch is `on` when its unit file is there and `IsEnabled` says yes. `tray.autostart` that is `on` while `IsActive` says no also has the member `reason` with `the ghost is not running; see tray.log`
- [ ] Add `POST /settings/link`, modeled on the owner-mint route (`RouteOwnerMint` in `HttpReducer`): a request with an `Origin` header gets 400, a request with no owner token or a wrong one gets 401, and a request over the limit of its own limiter key gets 429. It needs no session and answers with a URL of the form `http://127.0.0.1:<port>/settings#code=<code>`. This slice owns the three API rows of `HttpRoutes.cs` and their `RouteId` entries, with the row flags that give the link route the owner check and random bytes; the last slice adds the rows of the page
- [ ] Keep two stores in the daemon state as `PageCodes<SettingsGrant>`, beside the codes of the secret page. A link code lives 60 seconds and works one time: the first `GET /settings/state` that carries it uses it up (`Redeem`) and gets a page token in the member `token` of the answer. A page token lives 600 seconds and is read with `Peek`. A daemon restart drops each code and each token
- [ ] Create `native/src/Dg.Daemon/Settings/SettingsRoutes.cs` with `GET /settings/state` and `POST /settings/set`, both with the loopback Host check and one limiter key of their own. Both read the header `X-Dg-Settings-Code`: `GET /settings/state` takes a link code or a page token, and `POST /settings/set` takes a page token only. `GET /settings/state` takes a request with no `Origin` or with the local-page `Origin`; `POST /settings/set` needs the local-page `Origin` and `Content-Type: application/json`
- [ ] The route code is a reducer, as `SecretIntake` is: the config write, the unit file write and the runner calls are effects that the interpreter of the daemon runs. No reducer does file or process work
- [ ] `POST /settings/set` takes a JSON body of at most 1024 bytes with exactly the two members `key` and `value`, and answers 200 with the new state body. A body with another member, a member two times, or a value of the wrong JSON type for its key (a string for `tray.style` and `tray.motion`, a boolean for the two login switches) is a `bad value`
- [ ] `tray.style` and `tray.motion`: write the value through `ConfigEdit`, which parses the new file text with `DgConfig.Parse` before it writes. A value that is not in the list of its key changes no byte of the file
- [ ] `tray.autostart`: `true` installs the tray login unit and starts it now; `false` removes the unit and stops its ghost now. Use `TrayLoginUnit`. A refusal of `Install` gives 409 with its reason. The state body of the answer comes from the real unit state after the call
- [ ] `daemon.autostart`: `true` writes the daemon unit file, reloads the manager and calls `AutostartCommands.Enable`; `false` calls `AutostartCommands.Disable`. This is new code beside `AutostartVerb.InstallAsync`, which is not called: it runs `enable --now`, the linger step and a daemon start. Neither value stops, starts or restarts the daemon that serves the page
- [ ] On Windows and macOS in this release, the state of `tray.autostart` is `unavailable` with the reason `not built for <system> yet`, and a write of it answers 409. The same holds for `daemon.autostart` when the unit kind is not systemd, and for both switches on WSL
- [ ] Write one line to the daemon log for each change: `settings: <key> = <value>`. The line holds no code
- [ ] No `/settings` route takes the bearer of an agent session, and no other route takes a settings code
- [ ] Add a daemon test: 20 rounds of `GET /healthz`, `GET /jobs` and `GET /sessions/local` with the owner token header do not move the idle time of the daemon. Stop and report when it cannot pass: `docs/jobs-and-services.md` then needs another sentence
- [ ] Do the size step of `## Size Ledger` and add the line of this slice to that section

#### Testing Criteria
##### Contracts
- [ ] Contract: the systemd text of the tray spec holds each of these lines: `Description=DeeGee taskbar ghost`, `After=graphical-session.target`, `PartOf=graphical-session.target`, `StartLimitIntervalSec=300`, `StartLimitBurst=5`, `Restart=on-failure`, `RestartSec=5`, `RestartPreventExitStatus=3`, `KillMode=process`, `WantedBy=graphical-session.target`; it does not hold `default.target`
- [ ] Contract: the `ExecStart` line of the tray unit ends with the word `tray` in quotes, and its first word is the same program path as in the daemon unit
- [ ] Contract: the systemd, launchd and Windows texts of the daemon spec are the same bytes as before this slice (a golden test from the base commit)
- [ ] Contract: `Disable` and `Enable` give the argument lists `systemctl --user disable <unit>` and `systemctl --user enable <unit>` for `dg-daemon.service` and for `dg-tray.service`; no list holds `--now`, `start`, `stop` or `restart`
- [ ] Contract: `dg tray autostart status --json` with no unit prints `{"unit":"dg-tray","kind":"systemd","installed":false,"enabled":false,"active":false}` and exits 0
- [ ] Contract: with a unit file and a fake runner whose `is-enabled` exits 1, `status --json` has `"installed":true,"enabled":false`; a runner that fails for `is-active` gives `"active":false`
- [ ] Contract: `dg tray autostart install` with a fake runner whose `is-active graphical-session.target` does not say `active` prints the one stderr line `dg tray autostart: no desktop session found (graphical-session.target is not active). Next: start dg tray from the autostart list of your desktop.`, exits 1 and writes no file
- [ ] Contract: with `WSL_DISTRO_NAME` set, `install` prints `dg tray autostart: the taskbar ghost is not built for WSL.`, exits 1 and runs no command; with a user manager that does not answer, it prints `dg tray autostart: systemd is needed for the login start of the ghost.` and exits 1
- [ ] Contract: on Windows and macOS, `dg tray autostart install` prints `dg tray autostart: the taskbar ghost is not built for <system> yet.` with `Windows` or `macOS` and exits 1
- [ ] Contract: `POST /settings/link` with the owner token header and no `Origin` header answers 200 with the body `{"url":"http://127.0.0.1:<port>/settings#code=<code>"}`; the code is at least 32 characters of the URL-safe base64 set
- [ ] Contract: `POST /settings/link` answers 400 for a request with an `Origin` header, 401 for no owner token header and for a wrong token, and 429 over its limit. It mints no code in those cases
- [ ] Contract: `GET /settings/state` with a live link code answers 200 with a body of this shape: `{"version":"<dg version>","token":"<page token>","tray":{"style":"dg","motion":"full","autostart":"off"},"daemon":{"autostart":"on"},"browser":{"pwMode":"auto","phiSites":[]}}`. With a page token the body has no member `token`
- [ ] Contract: each `autostart` value is one of `on`, `off` and `unavailable`; with `unavailable` the object also has the member `reason`
- [ ] Contract: `POST /settings/set` with `{"key":"tray.style","value":"system"}` answers 200, the body has `"style":"system"`, and the config file of the test home then parses with `tray.style` `system` in both runtimes; `{"key":"tray.motion","value":"still"}` does the same with `"motion":"still"`
- [ ] Contract: `POST /settings/set` answers 400 with `{"error":"unknown setting"}` for each of the keys `pw.mode`, `pw.phi_sites`, `ssms.allow_send`, `plugins.x.source`, `front.enabled` and `tray.color`, and the config file has the same bytes as before
- [ ] Contract: `POST /settings/set` answers 400 with `{"error":"bad value"}` for `tray.style` with `native`, for `tray.motion` with `slow`, for `tray.style` with the boolean `true`, for `tray.autostart` with the string `yes`, for a body with no `value`, and for a body with a third member; nothing is written
- [ ] Contract: `GET /settings/state` and `POST /settings/set` answer 401 with `{"error":"link expired"}` for no code header, for an unknown code, for a link code that is 61 seconds old, for a link code that was used one time, and for a page token that is 601 seconds old (fake clock). `POST /settings/set` with a live link code also answers 401
- [ ] Contract: a page token is still good for a second and a third request inside its 600 seconds
- [ ] Contract: `POST /settings/set` answers 400 and writes nothing for a request with no `Origin`, with `Origin: null`, with `Origin: http://127.0.0.1:<other port>` and with a `text/plain` body; `GET /settings/state` answers 400 for a foreign `Origin`; an `OPTIONS` request gets no `Access-Control-Allow-*` header
- [ ] Contract: `POST /settings/set` with `daemon.autostart` `false` gives the fake runner exactly one call, `systemctl --user disable dg-daemon.service`; with `true` the runner gets the unit file write, the manager reload and `systemctl --user enable dg-daemon.service`, and no other call. No call holds `--now`, `start`, `stop`, `restart` or `enable-linger`
- [ ] Contract: `POST /settings/set` with `tray.autostart` `true` gives the fake runner the manager reload and `enable --now dg-tray.service`; with `false`, `disable --now dg-tray.service`
- [ ] Contract: `dg config set tray.style system` and `dg config set tray.motion still` now exit 0 in both runtimes and write `[tray]` with the key; `dg config set tray.style native` exits 1, names `dg or system`, and writes nothing
- [ ] Contract: the rows `tray.style` and `tray.motion` of `docs/config.md` hold `settings page` and `dg config set`, and no longer hold `does not write it`
- [ ] Contract: 20 poll rounds of the tray (`/healthz`, `/jobs`, `/sessions/local`) do not move the idle time of the daemon
- [ ] Happy path: `install` with an active `graphical-session.target` writes `dg-tray.service` into the temporary unit folder and gives the fake runner, in order: a manager reload, then `enable --now dg-tray.service`
- [ ] Happy path: `remove` gives the fake runner `disable --now dg-tray.service`, deletes the unit file, and reloads the manager
- [ ] Happy path: `install` two times in a row gives the same unit file bytes and exit code 0 both times
- [ ] Happy path: `dg __complete tray autostart` offers `install`, `remove` and `status`
- [ ] Happy path: a write of `tray.style` into a config file that has other sections and comments keeps each other line of the file
- [ ] Happy path: a write of `tray.style` with no config file creates the file with only the `[tray]` section
- [ ] Happy path: after `daemon.autostart` `false` on a real test daemon, `/healthz` answers 200 and the daemon pid is the same
- [ ] Happy path: the existing tests of `dg config set` pass with no edit after the move to `ConfigEdit`
- [ ] Edge: `remove` with no unit file exits 0 and prints that the taskbar ghost is not installed
- [ ] Edge: the tray install runs no linger command, no WSL task and no daemon start; the daemon install runs them as before
- [ ] Edge: `dg autostart status` and `dg daemon autostart status` report the daemon unit as before and do not name `dg-tray`
- [ ] Edge: the config file changes between the read and the write of `ConfigEdit` (through the seam that the tests of `dg config set` use); the write runs again, and the file holds both changes
- [ ] Edge: a body of 1025 bytes answers 413 and writes nothing
- [ ] Edge: a daemon restart makes each old code answer 401
- [ ] Edge: `POST /settings/link` has the same request limit as the owner-mint route, under its own limiter key: a request over the limit gets 429, and the limiter of `/chat/code` is not used up by it. `GET /settings/state` and `POST /settings/set` answer 429 over the limit of their own key
- [ ] Edge: `tray.autostart` is on and `is-active` says no; the state body has `"autostart":"on"` and the reason `the ghost is not running; see tray.log`
- [ ] Edge: with a launchd or a Windows task unit kind, `daemon.autostart` is `unavailable`, and a write of it answers 409
- [ ] Error: when the fake runner returns exit code 1 for `enable --now`, `install` exits 1 and prints the last stderr line of the runner after `dg tray autostart: `
- [ ] Error: `dg tray autostart` with no verb and with an unknown verb exits 2 and prints the usage line
- [ ] Error: when the fake runner fails for `tray.autostart`, the answer is 500 with `{"error":"failed","reason":"<last stderr line>"}`, and the state body of the next read shows the real unit state
- [ ] Error: `tray.autostart` `true` when `Install` refuses (`graphical-session.target` is not active) answers 409 with that reason, and the state says `off`
- [ ] Error: a config file that does not parse gives 409 with `{"error":"config","reason":"<parser text>"}` for a `tray.style` write, and the file has the same bytes as before
- [ ] Security: the unit file holds no token and no environment value but the `DG_HOME` and XDG paths that the daemon unit also holds
- [ ] Security: the bearer of a live agent session in place of the settings code gets 401 on both routes
- [ ] Security: a settings code in the place of a session token or of a secret-page code gets the refusal of those routes on `/chat`, `/overwatch`, `/secret` and `/jobs`
- [ ] Security: `SettingsKeys` has exactly four entries, and a test fails when an entry is added without a change of the test
- [ ] Security: the daemon log and each error body hold no settings code and no owner token; a test scans them for the test values
- [ ] Security: the answer of `GET /settings/state` holds no path of the home folder, no token and no value of a config section other than `tray` and `pw`

#### Acceptance Criteria
- [ ] Given a Linux desktop session, when a person runs `dg tray autostart install`, then a unit `dg-tray` exists, is enabled for the graphical session and is started
- [ ] Given the unit is installed, when a person runs `dg tray autostart remove`, then the unit is gone and its process is stopped
- [ ] Given a machine whose `graphical-session.target` is not active, when `dg tray autostart install` runs, then it exits 1 with the reason and the next step, and writes no file
- [ ] Given `dg tray` exits with code 3, when systemd sees the exit, then it does not start the unit again
- [ ] Given the daemon unit, when this slice is merged, then its text and its commands are unchanged
- [ ] Given the ghost started the daemon and no daemon unit exists, when the tray unit stops, then the daemon and its jobs keep running
- [ ] Given a running native daemon, when the tray asks for a settings link with the owner token, then it gets a link that opens the page one time within 60 seconds; the page then works for 10 minutes, and no agent session is needed
- [ ] Given a live settings link, when the page sets the menu style to `system`, then the config file holds `[tray]` with `style = "system"` and each other line of the file is unchanged
- [ ] Given a live settings link, when the page turns `Start DeeGee at login` off, then the daemon unit is disabled and the daemon keeps running
- [ ] Given a live settings link, when the page turns the taskbar ghost off, then the tray unit is removed and the ghost stops
- [ ] Given an agent session token, when an agent calls a `/settings` route with it, then the answer is 401
- [ ] Given the list of settings that the page can write, when a reviewer reads `SettingsKeys`, then it holds four keys, and none is a send switch, a plugin source, a PHI setting or an approval
- [ ] Given the gap release is published, when a person on the Linux release runs `dg config set tray.style system` and then runs the gap release again, then the gap release reads the file with no error

### Slice 8 — page-install-docs

#### Engineering
- [ ] This slice has three parts, in this order: the settings page, the install default, the docs
- [ ] Create `pkg/pages/src/settings/page.ts`, `main.ts` and `style.css`, in the shape of `pkg/pages/src/secret`. Add the entry `settings` with the title `DeeGee - Settings` to the `PAGES` list of `pkg/pages/build.ts`
- [ ] Serve the page from the native daemon, as the secret page is served: add `settings.html` and `settings.js` to the `EmbeddedResource` block and to the `CheckPagesDist` target of `native/src/Dg.Daemon/Dg.Daemon.csproj`, raise the cache of `LocalPages` by two slots with two new `Answer` cases, and add to `HttpRoutes.cs` the rows for `GET /settings` and its script and the rows that keep each other method on `/settings` closed. The settings API slice owns the API rows
- [ ] Update the page lists of `PagesBuildTargetTests.cs` and `LocalPagesTests.cs` and the route walk of `HttpRoutesTests.cs`. Do not add `/settings` to `pkg/common/fixtures/daemon/http/pages.json`: the Bun daemon has no such page. Check that `pkg/dg-daemon/src/server/page-assets.ts` and `pkg/dg-daemon/__tests__/build-pages-shim.ts` still build with the longer `PAGES` list
- [ ] Add a test to `Dg.Daemon.Tests/Pages`: the embedded `settings.js` holds the texts `X-Dg-Settings-Code`, `/settings/state` and `/settings/set`, the same literals that `SettingsRoutes` has
- [ ] The page reads the link code from the part of the address after `#code=`, removes that part from the address bar with `history.replaceState`, sends the code one time with `GET /settings/state`, and keeps the page token of the answer in one variable. It writes neither value to storage or to a cookie, and it puts neither into a URL
- [ ] On load the page calls `GET /settings/state` with the header `X-Dg-Settings-Code` and draws three sections in this order: `Taskbar ghost`, `DeeGee at login`, `Browser automation`
- [ ] `Taskbar ghost` holds a radio group with the legend `Menu style` and the two choices `DeeGee` and `System`, with the help text `System uses the menu of your desktop. It also works with a screen reader.`; a checkbox `Keep the ghost still` with the help text `Off follows the motion setting of your desktop.`; and a checkbox `Show the taskbar ghost` with the help text `On starts the ghost at login and now. Off also stops it now. A ghost that you started by hand keeps running.`
- [ ] `DeeGee at login` holds one checkbox `Start DeeGee at login` with the help text `Off does not stop DeeGee now.`
- [ ] `Browser automation` holds two read-only rows: `Mode` with the value of `pwMode`, and `PHI sites` with one line for each site key or the word `none`. It has no input, no button and no link
- [ ] Each change of a control sends one `POST /settings/set` at once, with the page token. While the request runs, the control has `aria-disabled`, takes no input and keeps the focus. On 200 the status line shows `Saved.` and the page draws the state of the answer. On an error the control goes back to its old value and the status line shows the `reason` of the answer, or `Could not save.`
- [ ] A setting whose state is `unavailable` shows a disabled control and its reason as text. A setting that is `on` with a `reason` shows the control as checked and the reason beside it
- [ ] When there is no code in the address, or a request answers 401, the page shows only the text `This link has expired. Open Settings from the taskbar ghost again.` and no control, and moves the focus to that text. A reload of the page gives the same text: the link code works one time
- [ ] Markup: one `h1` with `DeeGee settings`; each section is a `section` with an `h2`; the radio group is a `fieldset` with a `legend`; each input has a `label`; the status line has `role` `status`. Each control can be reached with Tab and has a visible focus mark
- [ ] Style: use the theme tokens that the build already gives to the other pages, the square look of the dg pages, and `prefers-color-scheme` for light and dark. The page has no animation and no transition
- [ ] Put each text that comes from the daemon into the page with `textContent`. The page uses no `innerHTML` for such text, no inline script, no inline style attribute and no request to another origin
- [ ] `settings.html` and `settings.js` together are at most 25000 bytes. Add this limit as one more test to `pkg/pages/__tests__/size-budget.spec.ts`. Stop and report when the built files are over the limit; do not raise it
- [ ] Create `pkg/skills-cli/src/install/tray-autostart.ts` beside `daemon-autostart.ts`, with `ensureTrayAutostart({ fresh, enabled, env, spawn, log })`. It holds no OS logic: the native command `dg tray autostart install` decides if a desktop exists
- [ ] Read `fresh` one time at the top of `runInstall`, before `installNewestProgram` runs, and pass it down to each place that calls `ensureDaemonAutostart`. `fresh` is true only when there is no `current` link (`readCurrentVersion`), no install marker (`readMarker`) and no daemon login unit. `dg update` calls `runInstall`, so an update is never fresh
- [ ] Rule for a fresh install: run `dg tray autostart install` with the newly installed program (the path of `programCommand`, never a `dg` from `PATH`). When the program install failed, skip the step
- [ ] An install that is not fresh (a second `dg install`, and each `dg update`) runs no tray command. The unit names `<DataDir>/bin/current/dg`, so it needs no change, and the running ghost replaces itself
- [ ] Skip the tray step, and write one log line, for each of: `--agent-only`, `--skills-only`, `--local`, `--no-autostart`, `DG_AUTOSTART=0`, and the new flag `--no-tray`. `--cli-only` does not skip it: that install also turns the login start of the daemon on
- [ ] A failure of the tray step is a log line and never fails the install, as in `daemon-autostart.ts`. The time limit of each command is 60 seconds
- [ ] Log lines: on success `tray: the DeeGee ghost starts at login. Turn it off on the settings page or with dg tray autostart remove.`; on a refusal or an error `tray: skipped: <the stderr line of the command, after "dg tray autostart: ">`, which already holds the next step; on a skip by flag `tray: skipped by <flag or variable>`
- [ ] Call `ensureTrayAutostart` directly after each `ensureDaemonAutostart` call of `pkg/skills-cli/src/install/cli.ts`, with the same `enabled` value and with `fresh`
- [ ] Add the flag `--no-tray` to the install command and its help (the flag list is in `pkg/skills-cli/src/commands/install.ts`): `do not turn the taskbar ghost on at login`. Write the completion tree again with `bun scripts/completion-trees.ts dg-skills`. `bootstrap.sh` takes `--no-tray` in its option parser, and `bootstrap.ps1` gets a switch `-NoTray`, as `--no-autostart` and `-NoAutostart` are done
- [ ] In `updateAutostart` of `pkg/skills-cli/src/update/run.ts`: when the daemon unit file is there and `systemctl --user is-enabled dg-daemon.service` does not exit 0, return `false`, so that an update does not turn on a login start that the person turned off on the settings page
- [ ] Each test passes a fake `spawn` and a temporary home. No test writes a real login unit or starts `dg tray`
- [ ] Docs part: write `pkg/skills-test/__tests__/tray-docs.spec.ts` with the docs Contracts first and see it fail. Take the facts from `## Spike Results`, `## Size Ledger`, `## Hand Check` and the help output of `dg tray`; put no measured number into a test
- [ ] Create `docs/tray.md` with these parts: what the four ghost pictures mean; how to start it (`dg tray`, the login unit, the default for a new desktop install); the drop-down in the DeeGee style and in the system style; keyboard use; a table of desktops (DeeGee panel, system menu only, or no tray host, with a row for a session with no display); the settings page, with the switch `Keep the ghost still` and the key `tray.motion` (`still` keeps it still; `full` follows the desktop); the output of `dg tray state --json`; the limits
- [ ] In the limits part of `docs/tray.md`, say each of these: the drawn panel shows at most 12 jobs and Latin-1 text; a scheduled job has no start or stop there; the menu holds no approval; Stop ends running jobs and agent sessions and does not stop DG Phone; the confirm step protects against a wrong click and is not a security control; the tray gives no power that the `dg` commands do not give; `Show the taskbar ghost` acts on the login unit, so a ghost that a person started by hand keeps running; the ghost holds itself still when its own CPU use is over its budget for 5 minutes
- [ ] In `docs/tray.md`, say that a daemon that the ghost starts when no daemon login unit exists gets the environment of the login unit of the ghost, which has no shell `PATH`, so a job can see other values than after a start from a terminal; and that such a daemon keeps running when the ghost stops
- [ ] In `docs/tray.md`, say that Windows and macOS are not built yet and that `dg tray` exits with code 3 there, and that `dg tray autostart install` refuses on WSL
- [ ] Update `docs/install.md`: a new desktop install turns the ghost on at login; `--no-tray`; the commands `dg tray autostart install`, `remove` and `status`; the off switch on the settings page; an update and a second `dg install` change nothing for the ghost; the login start needs systemd and an active `graphical-session.target`; a person runs `dg tray autostart remove` before dg is removed; `dg update` keeps a daemon login start that was turned off, and `dg install` run by hand turns it on again
- [ ] Update `docs/AGENT-INSTALL.md`: `dg tray autostart install` needs a desktop session; an agent must not turn the ghost on for a person who turned it off, and must not mint or open the settings link
- [ ] Update `docs/jobs-and-services.md` where it describes the idle exit of the daemon: a poll of the ghost is not activity. Keep the rule that is there (no active session, no open connection, no enabled job), and say that the ghost then shows `off` and that a daemon with an enabled job never goes idle
- [ ] Create `docs/runbooks/taskbar-ghost.md` and add its row to `docs/runbooks/INDEX.md`, with the front matter (`title`, `purpose`, `owner`, `last_verified`, `tags`) and the row form of the other runbooks, and the tags `team:dg`, `component:tray`, `type:cli`. Run the specs `runbook-age`, `runbook-plan` and `runbook-skill`. One part for each failure: no ghost after login (bar with no tray host, `graphical-session.target` not reached, an exit code in `tray.log`); `dg tray autostart install` refuses (WSL, no systemd, `graphical-session.target` not active: start `dg tray` from the autostart list of the desktop); a click opens the system menu in place of the panel; an older dg stops with `tray is not a dg config section` (update dg, or remove the `[tray]` section; `dg config edit` can write that section by hand in the gap release); the ghost is red (what a forced stop does); the ghost uses CPU (how to measure, and the three ways to stop the motion: the switch `Keep the ghost still`, `dg config set tray.motion still`, `dg tray autostart remove`); the ghost is the old version after an update
- [ ] In the runbook, add the release steps: the gap release is published before the Linux release is cut; the `Gap release:` line of the plan; the hand checks of `## Hand Check`; the `Budget-Increase:` lines
- [ ] Update the ADR pair of the tray-core slice with the final facts: the D-Bus client that the spike selected, the measured tray total and idle memory, and that the settings link is built. Check the number of the pair against the base again, add `pkg/pages/src/settings/**` and `pkg/skills-cli/src/install/tray-autostart.ts` to its `Covers` line, and run the ADR index generator
- [ ] Add one line with a link to `docs/tray.md` to the feature list of `README.md`
- [ ] Update `docs/DEVELOPER.md`: how the tray tests get a private bus and a fake compositor; the two generators `scripts/tray-glyphs.ts` and `scripts/tray-ghost-refs.ts`; how to write the golden files again with `DG_UPDATE_GOLDEN=1`, and that the person must accept new golden pictures
- [ ] Each doc uses American spelling and placeholder paths (`<state>`, `<log>`, `<home>`); no doc holds a home path, the name of a person or the name of a machine
- [ ] Do the size step of `## Size Ledger` and add the line of this slice to that section

#### Testing Criteria
##### Contracts
- [ ] Contract: `buildPages` writes `settings.html` and `settings.js`, and the title of the page is `DeeGee - Settings`
- [ ] Contract: `GET /settings` on the native daemon answers 200 with the HTML and with the same `Content-Security-Policy`, `X-Frame-Options: DENY` and cache headers as `GET /secret`; it needs no code
- [ ] Contract: with the address `/settings#code=abc`, the first request of the page is `GET /settings/state` with the header `X-Dg-Settings-Code: abc`, and after load `location.hash` is empty. Each later request carries the page token of the answer in that header, and no request URL holds a code
- [ ] Contract: after load, `localStorage`, `sessionStorage` and `document.cookie` hold no value that contains the link code or the page token
- [ ] Contract: with the state body of the settings API contract, the page shows the radio `DeeGee` as checked, the checkboxes `Keep the ghost still` and `Show the taskbar ghost` as not checked, and the checkbox `Start DeeGee at login` as checked
- [ ] Contract: a click on the radio `System` sends exactly one `POST /settings/set` with the body `{"key":"tray.style","value":"system"}` and the code header
- [ ] Contract: a click on `Show the taskbar ghost` sends `{"key":"tray.autostart","value":true}`; a click on `Start DeeGee at login` when it is checked sends `{"key":"daemon.autostart","value":false}`; a click on `Keep the ghost still` sends `{"key":"tray.motion","value":"still"}`, and a second click sends the value `full`
- [ ] Contract: the section `Browser automation` holds no `input`, `button`, `select`, `textarea` or `a` element, and shows `none` for an empty list of PHI sites
- [ ] Contract: a 401 answer replaces the page content with `This link has expired. Open Settings from the taskbar ghost again.`; the page then holds no input, and the focus is on that text
- [ ] Contract: `settings.html` plus `settings.js` are at most 25000 bytes
- [ ] Contract: `ensureTrayAutostart` with `fresh: true` runs exactly one command, whose arguments end with `tray autostart install`
- [ ] Contract: with `fresh: false`, `ensureTrayAutostart` runs no command and logs nothing
- [ ] Contract: with each of `--agent-only`, `--skills-only`, `--local`, `--no-autostart`, `--no-tray` and `DG_AUTOSTART=0`, it runs no command and logs one line that starts with `tray: skipped by `
- [ ] Contract: the success log line is `tray: the DeeGee ghost starts at login. Turn it off on the settings page or with dg tray autostart remove.`
- [ ] Contract: when the install command exits 1 with the stderr line `dg tray autostart: no desktop session found (graphical-session.target is not active). Next: start dg tray from the autostart list of your desktop.`, the log line is `tray: skipped: ` with the text of that line after `dg tray autostart: `, and `runInstall` still exits 0
- [ ] Contract: `dg update` runs no `dg tray` command, on a home with a tray unit and on a home with none
- [ ] Contract: a fresh install with `--cli-only` runs the tray step; a fresh install on WSL logs `tray: skipped: the taskbar ghost is not built for WSL.`
- [ ] Contract: `updateAutostart` returns `false` for a daemon unit file whose `is-enabled` answer is `disabled`, and `undefined` for one that is enabled
- [ ] Contract: `dg install --help` lists `--no-tray` with the text `do not turn the taskbar ghost on at login`
- [ ] Contract: `docs/tray.md` exists and holds each of these texts: `dg tray`, `dg tray state --json`, `dg tray autostart`, `tray.style`, `tray.motion`, `Keep the ghost still`, `system`, `no agent session`, `Running jobs stop and agent sessions end`, `not a security control`, `exit code 3`
- [ ] Contract: `docs/tray.md` does not say that DG Phone stops; a test finds no line that holds both `Phone` and `stop` but the one sentence that says that it does not stop
- [ ] Contract: `docs/runbooks/taskbar-ghost.md` exists with the five front matter keys, `docs/runbooks/INDEX.md` has one row that links to it, and the runbook holds each of these texts: `tray is not a dg config section`, `graphical-session.target`, `tray.log`, `dg tray autostart remove`, `tray.motion`, `Gap release`
- [ ] Contract: `docs/install.md` holds `--no-tray` and `dg tray autostart remove`, and says that an update does not turn the ghost on
- [ ] Contract: `docs/adr` and `.agents/decisions` hold the tray record with the same file name; the decision record names ADR 0058, ADR 0031 and ADR 0004, and its `Covers` line names `native/src/Dg.Tray/**`, `native/src/Dg.Daemon/Settings/**` and `pkg/pages/src/settings/**`
- [ ] Contract: the JSON sample of `dg tray state --json` in `docs/tray.md` parses and has exactly the member names of `native/tests/Dg.Tray.Tests/fixtures/tray-state-on.json`
- [ ] Happy path: after a 200 answer the status line shows `Saved.` and the controls show the state of the answer body
- [ ] Happy path: with `phiSites` of two site keys, the row `PHI sites` shows two lines with those keys as text
- [ ] Happy path: with `prefers-color-scheme: light` the page uses the light tokens, and with `dark` the dark tokens
- [ ] Happy path: a full fake install into an empty home runs the daemon autostart step and then the tray step, in that order
- [ ] Happy path: a second `dg install` into the same home runs no `dg tray` command: a person who turned the ghost off does not get it back
- [ ] Edge: with no `#code=` in the address the page sends no request and shows the expired text
- [ ] Edge: a state with `"autostart":"unavailable"` and a reason shows the checkbox as disabled and the reason beside it
- [ ] Edge: a state with `"autostart":"on"` and a reason shows the checkbox as checked and the reason beside it
- [ ] Edge: a reload of the page inside the 10 minutes shows the expired text
- [ ] Edge: while a request runs, a second click on the same control sends no second request, and the control has the focus after `Saved.` shows
- [ ] Edge: a PHI site value that holds `<img src=x onerror=alert(1)>` shows as text, and the page creates no `img` element
- [ ] Edge: each input of the page has a label that a test finds by its text, and the Tab order is: `DeeGee`, `System`, `Keep the ghost still`, `Show the taskbar ghost`, `Start DeeGee at login`
- [ ] Edge: the install command runs longer than 60 seconds; the step logs a skip and the install exits 0
- [ ] Edge: a home with no `current` link, no install marker and no daemon unit is fresh; a home with one of the three is not
- [ ] Edge: when the program install failed, the tray step runs no command, and no `dg` from `PATH`
- [ ] Edge: a fresh install with `DG_HOME` set gives the same `DG_HOME` to the native command
- [ ] Edge: no file of this fixed list holds `/home/`, `C:\Users` or an email address: `docs/tray.md`, the runbook, `docs/install.md`, `docs/AGENT-INSTALL.md`, `docs/DEVELOPER.md`, `docs/jobs-and-services.md`, and the tray record in both ADR folders. The placeholder path `~/.config/systemd/user` is allowed
- [ ] Edge: each relative link of `docs/tray.md` and of the runbook points at a file that exists
- [ ] Edge: the desktop table of `docs/tray.md` has one row or more for each of: DeeGee panel, system menu only, no tray host
- [ ] Error: a 500 answer with a `reason` puts the control back to its old value and shows the reason in the status line
- [ ] Error: a failed network request shows `Could not save.` and puts the control back
- [ ] Error: `spawn` throws; the step logs `tray: skipped: <message>` and the install exits 0
- [ ] Error: the docs test fails with the name of the missing text when one of the Contract texts is removed
- [ ] Security: a test reads the built `settings.html` and `settings.js` and finds no inline script, no `style` attribute, no `eval` and no URL of another origin. The page purity spec does not check this
- [ ] Security: the page holds no control and no text that offers an approval, a grant or an `always allow` choice
- [ ] Security: the tray step passes no token and no extra environment value to the command, and it starts the program by an argument list with no shell

#### Acceptance Criteria
- [ ] Given the ghost menu, when the person presses `Settings`, then the browser opens the settings page of DeeGee and the page shows the current menu style and the two login switches
- [ ] Given the settings page, when the person selects `System`, then the page says `Saved.`, and at most one poll later a click on the ghost opens the system menu
- [ ] Given the settings page, when the person turns `Keep the ghost still` on, then the page says `Saved.`, and at most 5 seconds later the ghost in the bar is a still picture
- [ ] Given the settings page, when the person turns `Show the taskbar ghost` off, then the ghost leaves the bar and does not come back at the next login
- [ ] Given the settings page, when the person turns `Start DeeGee at login` off, then DeeGee keeps running now and does not start at the next login
- [ ] Given the settings page, when the person reads `Browser automation`, then the person sees the browser mode and the PHI sites and can change nothing there
- [ ] Given a link that was opened before, or a page that is more than 10 minutes old, when the person uses it, then the page says that the link has expired and how to open it again
- [ ] Given only a keyboard, when the person uses the page, then each control can be reached and changed
- [ ] Given a Linux desktop with no dg, when a person installs dg, then the ghost is in the bar after the install and after the next login, and the install log says how to turn it off
- [ ] Given a machine with no desktop, when a person installs dg, then the install succeeds, no tray unit exists, and the log says why
- [ ] Given a person who has dg and no ghost, when `dg update` or a second `dg install` runs, then no ghost appears
- [ ] Given a person who has the ghost, when `dg update` runs, then the unit file is unchanged and the running ghost replaces itself with the new version
- [ ] Given `dg install --no-tray` on a new desktop, when the install ends, then no tray unit exists
- [ ] Given a person who turned `Start DeeGee at login` off on the settings page, when `dg update` runs, then the login start stays off
- [ ] Given a person who sees the ghost for the first time, when the person reads `docs/tray.md`, then the person knows what each picture means, how to open the menu, and how to turn the ghost off
- [ ] Given a ghost that does not show after login, when an operator follows the runbook, then each step names one command and what its output must be
- [ ] Given an older dg that stops on `[tray]`, when an operator reads the runbook, then it gives the two fixes
- [ ] Given the ADR pair, when a reviewer reads it, then it says why `dg tray` has no Bun twin, why the settings link needs no session, and what the size cap is
- [ ] Given the docs of this slice, when the public repo check runs, then no home path, person or machine name is in them

## Slice Summaries
Slice 1 config-tray-section: built in worktree dg-ai-tray-config, branch feature/tray_config_section, 2 local commits (24b33c939 Bun, 05af03627 native), nothing pushed. Tests first: Bun specs and native Dg.Core.Tests failed before the code (18 Bun failures; native test project did not compile). After: bun test of dg-toml, config-command and config-docs specs pass (112); dotnet Dg.Core.Tests 2052 pass, 5 skipped (Windows only), 0 fail; Dg.Config.Tests 136 pass; one new Dg.Hooks.Tests test passes; bun test pkg/common pkg/skills-test plus the config specs: 7595 pass, 2 skip, 0 fail. Not proved: the full suites of both runtimes (acceptance item on no file changing under the real home or work tree); bundle 041 merge order (041 is not merged here). Extra file outside the slice list: native/tests/Dg.Hooks.Tests/Text/TrayConfigHookTests.cs, for the HookRuntime contract. PR draft: ~/.local/state/ai/adhoc/taskbar-spec/pr-1-config.md.
Slice 1 test check (ced068a25): mutated both runtimes (key list, held keys, case check, defaults, order, lookup, wire, section name, docs row); each mutation failed a test. Added two tests for the refusal before the config file is read. Unticked: full-suite temp-folder write check, and the bundle 041 merge check. Bun config list and doctor stay unproved (front door only).

## Agent Notes

## Issues Remediation

## Code Structure

Each entry is a contract between slices from the structure pass of 2026-12-26, updated by the review fold of the same day. Function bodies, private helpers and internal names are the choice of the slice engineer.

### Home of the tray code
- **Decision:** a new project `Dg.Tray` references only `Dg.Core` and holds the pure model, the pure renderer, the OS hosts and the `dg tray` command classes; `Dg.Cli` builds what needs the daemon lifecycle code and passes it in.
- **Home:** `native/src/Dg.Tray/**`, `native/src/Dg.Cli/TrayWiring.cs`, `native/src/Dg.Cli/CompositionRoot.cs`, `native/tests/Dg.Tray.Tests/**`
- **Rationale:** it keeps the rule that a group project references only `Dg.Core`, with no exception; `PhoneListenCommand` already shows the pattern.
- **Alternatives:** inside `Dg.Daemon` — puts a renderer and P/Invoke code for Wayland and D-Bus into the daemon project; `Dg.Tray` references `Dg.Daemon` — the first group-to-group reference, and it breaks the written rule.
- **Applies to:** slices 3, 4, 5, 6, 7

### Lifecycle and login unit seams
- **Decision:** `TraySeams` is a sealed record of delegates for daemon start, daemon stop (regular or force), daemon restart and the tray login unit; `TrayWiring.cs` builds them from the existing verbs and from `TrayLoginUnit`, and turns a `DaemonCliException` into `AActionResult.Failed`.
- **Home:** `native/src/Dg.Tray/TraySeams.cs`, `native/src/Dg.Cli/TrayWiring.cs`
- **Rationale:** the verbs stay where they are, and one file holds the one catch block.
- **Alternatives:** copy the lifecycle logic into `Dg.Tray` — duplicates the 255-second stop wait and the force path; move the verbs to `Dg.Core` — moves about 400 lines for one caller.
- **Applies to:** slices 3, 5, 7

### What moves to Dg.Core
- **Decision:** exactly three things move: the owner token header name (`OwnerToken.Header`, with `CliWire.OwnerTokenHeader` kept as an alias), the config edit code (`ConfigEdit`, from `ConfigSetCommand.Update` and `Place`) and `LogRotation` (from `Dg.Daemon/Services`, for `tray.log`); nothing else moves, and the phone lock is not shared.
- **Home:** `native/src/Dg.Core/Daemon/OwnerToken.cs`, `native/src/Dg.Core/Config/ConfigEdit.cs`, `native/src/Dg.Core/Files/LogRotation.cs`
- **Rationale:** the tray and the settings route need these three and cannot reference `Dg.Daemon` or `Dg.Config`; each other need is met by code that is already in `Dg.Core`.
- **Alternatives:** use `JobHost` from the tray — it needs a full host for two fields; write config through a socket frame — those frames are for the extension and write another file; a second log size cap in the tray — two copies of one rule.
- **Applies to:** slices 3, 5, 7

### Menu state and the one job-state map
- **Decision:** `TrayState` (`Daemon`, `Busy`, `Jobs`, `PendingJobs`, `Style`, `Motion`, `BoardLive`, `Version`) and `JobRow` (`Name`, `Shown`, `Allowed`, `Detail`, `LogFile`) are the only state that crosses a layer; `JobStateMap` is the one place that maps a `/jobs` row (its name is the wire key `label`), and `IconState` is one pure function of `TrayState`.
- **Home:** `native/src/Dg.Tray/Model/TrayState.cs`, `JobRow.cs`, `JobStateMap.cs`, `IconState.cs`
- **Rationale:** `Shown` and `Allowed` are two fields because they differ (a job in backoff shows as failed and still allows stop); the wire already tells a crash from a stop, so no daemon change is necessary; `PendingJobs` stops a second click while a job stop of up to 240 seconds runs.
- **Alternatives:** one enum for state and actions — hides the backoff case; a `failed` field on the wire — a change in two runtimes for no gain now.
- **Applies to:** slices 3, 4, 5, 6

### Actions and results
- **Decision:** `ATrayAction` has six sealed cases: `Start(target)`, `Stop(target, Confirm)`, `Restart(target, Confirm)`, `ViewLog`, `OpenBoard` and `OpenSettings`, with a target of `Daemon` or `Job(name)` and a `Confirm` of `None`, `Regular` or `Forced`; an action returns `AActionResult` (`Done`, `Refused(Reason)`, `Failed(Message)`) and never throws; the confirm step is a pure rule on state, and the runner refuses a confirm kind that does not fit a new poll; while a stop or a restart runs, the state is busy and never `Problem`.
- **Home:** `native/src/Dg.Tray/Model/ATrayAction.cs`, `AActionResult.cs`, `ActionRunner.cs`, `ConfirmRule.cs`, `DaemonPoll.cs`
- **Rationale:** the system menu and the panel build the same actions, and no host needs an exception handler; the confirm kind travels with the action so that a forced kill cannot follow a soft confirm text; the poll reads the pid file and `/healthz` through `DaemonLiveness`, because `DaemonResolver` prints a line and deletes a stale pid file on each call.
- **Alternatives:** exceptions for refusals — a handler in each host; a boolean result — loses the message for the status line; force decided from the state at run time — the person did not see that text.
- **Applies to:** slices 3, 4, 5, 6

### Seam between model, renderer and host
- **Decision:** four layers with data between them: the model gives `TrayState`; `PanelLayout.Build` gives a `PanelFrame` (premultiplied ARGB32 pixels and a hit map) and `NativeMenu.From` gives the system menu tree; `PanelController` turns input events into view state and actions; `ITrayHost` is the one interface (`SetIcon`, `SetToolTip`, `ShowPanel`, `HidePanel`, `SetSystemMenu`, `OpenUrl`, and a stream of `HostEvent`), and hosts do no layout. `Pixmap.ToSni()` is the one place that makes the bytes of a StatusNotifierItem picture.
- **Home:** `native/src/Dg.Tray/Model/**`, `native/src/Dg.Tray/Render/**`, `native/src/Dg.Tray/Host/ITrayHost.cs`, `Host/HostEvent.cs`, `Host/Pixmap.cs`, `native/src/Dg.Tray/TrayApp.cs`
- **Rationale:** the model and the renderer run in tests with no display, and a new OS adds one host and changes nothing above it; Windows and macOS are the planned second and third hosts, which is what justifies the interface. The scale is an integer input (1, 2, 3).
- **Alternatives:** one project for each OS — three more build legs for small code; an interface for the renderer — one implementation and no second planned.
- **Applies to:** slices 4, 5, 6

### Motion: rates and the still ghost
- **Decision:** the icon size and the two loop rates are data from the `Icon size:`, `Rate running:` and `Rate on:` lines of the spike; one rule makes the ghost still: `tray.motion` is `still`, or the desktop asks for reduced motion, or the CPU guard of the tray fired. The guard reads only the CPU time of the tray process over 5 minutes and has one step, to a still picture.
- **Home:** `native/src/Dg.Tray/Render/GhostClips.cs`, `native/src/Dg.Tray/TrayApp.cs`, `native/src/Dg.Tray/Linux/Desktop/DesktopPrefs.cs`
- **Rationale:** the tray cannot see the CPU cost of the bar and the compositor, which is the larger part of the budget, so the spike must fix the rates; a guard on its own cost is all that the tray can do at run time.
- **Alternatives:** a governor that steps to half speed at run time — it cannot measure what the budget names; no guard — a bad host could make the ghost cost CPU all day with no stop.
- **Applies to:** slices 2, 3, 4, 5, 7, 8

### D-Bus client
- **Decision:** the spike measures `Tmds.DBus.Protocol` against a small own session-bus client, and the package stays only when it costs less than 150000 bytes raw more than the own client and builds with no trim or AOT warning; the D-Bus part has a cap of 250000 bytes raw. The item registers with the one watcher name `org.kde.StatusNotifierWatcher`.
- **Home:** `native/src/Dg.Tray/Linux/Sni/**`
- **Rationale:** the package says that it works with NativeAOT, but its size is not known, and `Properties` and the DBusMenu layout are code to write in both cases.
- **Alternatives:** the package with no measure — an unknown size in a binary with little room under its size gate; the own client with no measure — more code to own for a gain that is not proved.
- **Applies to:** slices 2, 5

### Wayland client
- **Decision:** own managed wire code on the Unix socket, with the libc calls `sendmsg`, `recvmsg`, `memfd_create`, `ftruncate`, `mmap`, `munmap` and `close` in one file; integer scale only; no `libwayland-client` and no `libxkbcommon`. Keys are evdev key codes, and the Shift state comes from the key codes 42 and 54. The spike keeps its client and its fake compositor in `native/spikes/tray-wayland`, and the panel slice starts from them.
- **Home:** `native/src/Dg.Tray/Linux/Wayland/**`, `native/src/Dg.Tray/Linux/Native/WaylandLibc.cs`
- **Rationale:** the marshal call of the library is variadic and its interface tables need hand-built native memory, so the library saves no work; own code lets a test run a fake compositor on a socket pair; with no keymap, a modifier bit has no fixed meaning, and a key code has.
- **Alternatives:** `libwayland-client` by P/Invoke — the same protocol work plus native memory handling; a GTK layer-shell library — a large runtime need.
- **Applies to:** slices 2, 6

### Text drawing
- **Decision:** no OS text library; glyph outlines for three faces in the Latin-1 range are baked into one embedded resource and drawn by the same rasterizer as the rectangles and the ghost; a character outside the set draws as a `missing` box. The type spike writes the bake script, the glyph data, the rasterizer core, the glyph code and the PNG helper; the person accepts its specimen before pull request 2; the render slice copies those files byte for byte, and a later change of one specimen pixel needs a new acceptance.
- **Home:** `native/src/Dg.Tray/Render/Rasterizer.cs`, `Render/Glyphs.cs`, `Render/GlyphData.bin`, `scripts/tray-glyphs.ts`, `native/tests/Dg.Tray.Tests/Shared/Png.cs`, `native/spikes/tray-type/**` on the spike branch
- **Rationale:** the text is the same pixels on Linux, Windows and macOS, so the golden tests stay valid when a host is added, and each integer scale comes for free; the sharpness risk has a fallback of about 130000 bytes, so the person must see the text before the panel is built on it.
- **Alternatives:** Pango and Cairo — full text, but pixels then depend on the installed fonts and libraries; a bitmap atlas — about 130000 bytes raw and fixed sizes; FreeType — also needs font lookup; a specimen from a second rasterizer — the person would accept pixels that the product does not draw.
- **Applies to:** slices 2, 4

### Ghost frames and the check against the designs
- **Decision:** no stored pictures; `GhostFrames` holds the frame data of the approved prototype and the rasterizer draws a frame at the size that the host asks for, with a cache; the check has three layers: ghost frames against reference pictures with a tolerance and negative controls, panel layout against exact JSON and CSS pixel probes, panel pixels against golden pictures that the person accepts one time.
- **Home:** `native/src/Dg.Tray/Render/GhostFrames.cs`, `Render/GhostClips.cs`, `native/tests/Dg.Tray.Tests/refs/**`, `native/tests/Dg.Tray.Tests/golden/**`, `scripts/tray-ghost-refs.ts`
- **Rationale:** stored raw frames would cost about 430000 bytes, more than the room in the binary; the accepted screenshots are review pages with browser fonts, so they cannot be a pixel source.
- **Alternatives:** stored raw frames — breaks the size budget; frames as palette and run-length bytes — fits, but is a format to own; it is the fallback when the drawn frames miss the tolerance.
- **Applies to:** slices 4, 5

### The tray config section
- **Decision:** one section `[tray]` with two keys in `config.toml`: `tray.style` (`dg` or `system`, default `dg`) and `tray.motion` (`full` or `still`, default `full`); both validators learn both keys in the gap release, which refuses to set them, and the first release that can write them is the Linux release; the login switches are unit files, not keys.
- **Home:** `native/src/Dg.Core/Config/**`, `native/src/Dg.Config/**`, `pkg/common/src/node/dg-toml.ts`, `docs/config.md`
- **Rationale:** a dg that does not know the section or a key stops each command on it, so the readers must ship before the writers; `config.toml` stays the only user config.
- **Alternatives:** a file outside `config.toml` — breaks the one-config rule; `[tray]` with no gap — a one-step downgrade then fails; `tray.motion` added after the gap release — an older dg stops again.
- **Applies to:** slices 1, 3, 7

### Settings link, routes and write list
- **Decision:** `POST /settings/link` with the owner token and no `Origin` mints a link code with no session; the code works one time within 60 seconds, and the first `GET /settings/state` trades it for a page token that lives 600 seconds; the page calls `GET /settings/state` and `POST /settings/set` with the header `X-Dg-Settings-Code`; the write list is frozen at `tray.style`, `tray.motion`, `tray.autostart` and `daemon.autostart`; the daemon login switch uses `AutostartCommands.Disable` and `Enable` on systemd only, which never stop or start the daemon, and it is `unavailable` for each other unit kind; the Bun daemon has no `/settings`, and the tray maps its 404 to `Refused(NoNativeDaemon)`.
- **Home:** `native/src/Dg.Daemon/Settings/**`, `native/src/Dg.Daemon/Pages/LocalPages.cs`, `native/src/Dg.Daemon/Http/HttpRoutes.cs`, `pkg/pages/src/settings/**`, `native/src/Dg.Daemon/Autostart/AutostartCommands.cs`
- **Rationale:** the tray has the owner token and no session, and the secret page is the nearest precedent for a page with its own code; the link code is in the argument list of `xdg-open`, which other local users can read, so it must be short-lived and single-use as the chat code is; a fixed list keeps the send switches, plugin sources and PHI settings out of reach of the page.
- **Alternatives:** reuse `/chat/code` — needs a live session; a general config writer — reaches keys that must stay person-only; `disable --now` for the daemon switch — stops the server of the page; one code for 10 minutes — a long-lived write code in a process list.
- **Applies to:** slices 3, 7, 8

### Login unit, one copy and update
- **Decision:** `LoginUnit` takes a unit from the table `LoginUnits` (`Daemon`, `Tray`), and one new spec property `Graphical` ties the tray unit `dg-tray` to `graphical-session.target` with a start limit and `KillMode=process`; a small `TrayLoginUnit` installs, removes and reads it, and `AutostartVerb.InstallAsync` stays as it is; `install` refuses on Windows, macOS and WSL, with no systemd, and when `graphical-session.target` is not active; one copy is kept by an exclusive lock file `<state>/tray/tray.lock`; after an update the tray replaces itself with `<DataDir>/bin/current/dg`.
- **Home:** `native/src/Dg.Daemon/Commands/LoginUnit.cs`, `TrayLoginUnit.cs`, `native/src/Dg.Daemon/Autostart/**`, `native/src/Dg.Tray/TrayAutostartCommand.cs`, `native/src/Dg.Tray/TrayCommand.cs`
- **Rationale:** a parameter with a default keeps each existing call site as it is; the daemon install path holds a linger step, a WSL task and a daemon start that the tray must not run; `KillMode=process` keeps a daemon that the ghost started alive when the tray unit stops; a tray needs the graphical session, not the default target.
- **Alternatives:** copy the unit code for the tray — two code paths to keep equal; share the phone lock — pulls phone paths and verdicts into the tray; report `stale` and wait for a restart — the person keeps an old ghost; an XDG autostart file as a second path — a second thing to switch off and to read in each later slice.
- **Applies to:** slices 3, 5, 7, 8

### Command words, exit codes and fixed texts
- **Decision:** the commands are `dg tray`, `dg tray state [--json]` and `dg tray autostart install | remove | status [--json]`, native only; exit code 0 is success and also a second copy, 1 is a refusal or an error (also `no desktop session found`), 2 is a usage error, and 3 is only `not built for this system`, which the unit does not restart; the Bun `dg` answers with one fixed error and exit code 1.
- **Home:** `native/src/Dg.Tray/TrayCommand.cs`, `native/src/Dg.Tray/TrayAutostartCommand.cs`, `pkg/dg/src/**`
- **Rationale:** the install step, the settings route and the unit all read these codes and texts, so one slice cannot change one alone; exit code 3 for a missing session bus would make a start race at login final, and exit code 1 lets the unit try again inside its start limit.
- **Alternatives:** a Bun twin of the tray — not possible with direct OS calls; exit code 1 for `not built` — the unit would start it again until the start limit on each login.
- **Applies to:** slices 3, 5, 7, 8

### New desktop installs only
- **Decision:** `ensureTrayAutostart` turns the ghost on only for a fresh install: no `current` link, no install marker and no daemon login unit before the run; a later run does nothing for the ghost, because the unit names `<DataDir>/bin/current/dg`; the native command decides if a desktop exists; `dg update` keeps a daemon login start that the settings page turned off.
- **Home:** `pkg/skills-cli/src/install/tray-autostart.ts`, `pkg/skills-cli/src/install/cli.ts`, `pkg/skills-cli/src/update/run.ts`
- **Rationale:** `dg install` is also the update path and the hand re-run path, so a missing unit cannot mean a new install; a person who turned the ghost off does not get it back.
- **Alternatives:** a marker file — a second state file, and a wiped home would turn the ghost on again; turn it on at each install — undoes the off switch of the person; write the unit again at each update — the text does not change.
- **Applies to:** slices 7, 8

### Plan sections that carry values
- **Decision:** slices pass facts through four sections of `plan.md`, each written with `dg spec append-section`: `## Spike Results` (one line for each fixed prefix), `## Size Ledger` (one line for each product slice, and the size step that each of them runs), `## Build Inputs` (the `Gap release:` line, which the main loop writes) and `## PR Notes` (the `Budget-Increase:` lines for the pull request bodies).
- **Home:** `plan.md` of this bundle
- **Rationale:** a later slice reads a choice of the spike by its prefix and makes no choice again; the size cap is a sum over three pull requests, so it needs one ledger.
- **Alternatives:** a results file in the repo — throwaway data on master; values in slice summaries — free text that a slice cannot read by a fixed prefix.
- **Applies to:** slices 1, 2, 3, 4, 5, 6, 7, 8

## PR Plan

This bundle covers two releases: the gap release and the Linux release. It has three pull requests and one spike wave. Each pull request is built in its own worktree and branch, in this order, and no slice of a later pull request is merged into an earlier worktree. Execute mode stops at each line that starts with `OPERATOR GATE` and waits for the person. A stop rule of a slice (size, memory, CPU, `S-<n>`, `W-<n>`, `T-<n>`) is not an operator gate: it fires only on a measured number, and the main loop then takes that number to the person.

| Step | Slices | Before the build | Before the merge | Release |
| --- | --- | --- | --- | --- |
| Pull request 1 | 1 `config-tray-section` | none | none | Gap release: the first release that holds this pull request. The main loop then writes its tag into the `Gap release:` line of `## Build Inputs` |
| Spike wave, no pull request | 2 `spikes` | OPERATOR GATE 1 | Not merged. OPERATOR GATE 2 comes after it. The branch `spike/taskbar_ghost` stays local until pull request 3 is merged, then the main loop deletes it | none |
| Pull request 2 | 3 `tray-core`, then 4 `render` | Pull request 1 is merged. `## Spike Results` has a line that starts with `Spike: pass` and a line that starts with `Type specimen: accepted` | OPERATOR GATE 3 | Any release. A person sees nothing new: `dg tray state` works, and `dg tray` exits with code 3 |
| Pull request 3 | 5 `linux-icon-menu`, 6 `linux-panel`, 7 `settings-api`, 8 `page-install-docs`, in a chain | Pull request 2 is merged. The gap release is published, and `Gap release:` holds its tag | OPERATOR GATE 4 | Linux release: the first release that holds this pull request. It is a later release than the gap release |

The spike wave and pull request 1 have no dependency path between them and share no file, so they can run at the same time.

### Gates

- OPERATOR GATE 1, before slice 2 starts: stop. The spike shows a test icon in the bar and a test panel on the live desktop of the person, and it measures CPU there for 20 to 70 minutes. In that time the person does not use the desktop. The spike reads no real owner token, calls no real daemon, writes no config file and installs no login unit. The person says when the desktop is free, and says yes or no to one more test: a headless output of scale 2 that the spike makes and removes. The main loop then writes the line `Gate 1: passed <date>, headless output <yes or no>` into `## Build Inputs`.
- OPERATOR GATE 2, after slice 2 and before slice 3: stop. The main loop shows the person the lines of `## Spike Results` (the size, the memory, the CPU cost, and the icon size and the two rates that follow; a rate below the full one changes the approved motion) and the four type specimen files of `native/spikes/tray-type/specimen` on the spike branch. The person accepts the text or gives notes. After the acceptance the main loop writes the line `Type specimen: accepted <date>` into `## Spike Results`. When the person does not accept the text, the fallback is glyph bitmaps at fixed sizes (about 130000 bytes raw); the main loop decides that because of the size. When the spike ended with a stop, the work goes on only after the person decided how; the main loop then writes the line `Spike: pass by decision <date>: <what changed>`.
- OPERATOR GATE 3, before pull request 2 merges: stop. The person looks at the golden panel pictures of slice 4 beside the approved screenshots in `.agents/prototype/ghost-menu/accepted/`, and at the ghost sheet (four states, dark and light bar, three sizes) beside the approved prototype page. The main loop names the two planned differences from the prototype: a log line is cut and not wrapped, and a message shows in the header. The person accepts them or gives notes. After the acceptance the golden files are exact.
- OPERATOR GATE 4, before pull request 3 merges: stop. The person runs `## Hand Check` on the Linux desktop, and the main loop writes the result lines into that section and into the pull request.

### Rules

- Present the three pull request drafts (title and full body) for one approval before the first one opens (batch rule).
- A release between pull request 2 and pull request 3 is allowed. A release that holds pull request 3 and is not later than the gap release is not allowed; slices 5 and 7 stop on it.
- Each pull request body carries the `Budget-Increase:` lines of `## PR Notes`.
- Bundle 041 (`pw.blood`) changes the same config files, config fixtures and `docs/config.md` as slices 1 and 7. The pull request that merges second runs both fixture generators again after its rebase and merges no generated file by hand.
- Slices 4 and 6 copy files from the local branch `spike/taskbar_ghost`. Build pull requests 2 and 3 in a worktree of the clone that holds that branch.
- The follow-up bundles `taskbar_ghost_windows` and `taskbar_ghost_macos` start after the Linux release is out. `## Follow-up Bundles` holds their outlines.

## Build Inputs

Gate 1: passed 2026-12-28, headless output yes
Gap release: v10.2.0

The main loop puts `passed <date>, headless output yes` or `passed <date>, headless output no` in place of the `TBD` of `Gate 1:` after the person answered at `OPERATOR GATE 1`. Slice 2 stops while that line does not start with `Gate 1: passed`.

The main loop puts the tag of the gap release in place of `TBD` when that release is published. Slices 5 and 7 stop while the value is not a tag that holds the merge commit of pull request 1.

Reference desktop: Hyprland with waybar on Wayland (layer-shell, and a host for tray items). Each item marked `[desktop]` and each line of `## Hand Check` runs there.

## Spike Results

No result yet. Slice 2 writes one line for each of these prefixes, and slices 3 to 6 read them. A result line has its prefix at the start of the line; no line of this list is a result. Byte values are integers with no unit, and CPU values have one decimal place.

- Size, memory and CPU: `Baseline:`, `Stub delta:`, `Tmds delta:`, `Own client delta:`, `D-Bus client:`, `Lock:`, `Platform trim:`, `Tray idle RSS:`, `Version RSS delta:`, one `CPU:` line for each run, `Icon size:`, `Rate running:`, `Rate on:`, `Pixmap alpha:`, `Graphical target:`, `ItemIsMenu:`, `Desktop prefs source:`, `Spike delta:`.
- Wayland panel: `Activate coords:`, `Hint error px:`, `Panel anchor:`, `Close method:`, `Click passes through:`, `Keyboard before click:`, `Buffer scale:`, `Layer:`, `Wayland delta:`, `Spike total:`, `Show ms cold:`, `Show ms warm:`.
- Type: `Glyph data:`, `Specimen files:`.
- Last line of slice 2: the prefix `Spike:` and then `pass`, or `stop <rule>` with the measured value.
- The main loop adds a line with the prefix `Type specimen:` after `OPERATOR GATE 2`, and the lines `CPU final: on` and `CPU final: running` at `OPERATOR GATE 4`.
Baseline: raw 15181344, zstd 5781746, commit d1e8a506d, env SDK 11.0.100, Linux 7.3.9-arch1-1 x86_64, NativeAOT linux-x64
Stub delta: raw 12480, zstd 6508
Tmds delta: raw 326480, zstd 124496
Own client delta: raw 88048, zstd 33488
D-Bus client: own
Lock: fileshare
Platform trim: yes
Tray idle RSS: 15147008, PSS: 12440576
Version RSS delta: -229376
Spike delta: raw 88048, zstd 33488
Wayland delta: raw 50512, zstd 19473
Spike total: raw 138560, zstd 52961
Glyph data: 59972
Specimen files: native/spikes/tray-type/specimen

## Size Ledger

No line yet. Each product slice from 3 to 8 adds one line in this form: `slice <id>: head raw <bytes> zstd <bytes>; base raw <bytes> zstd <bytes>; PR delta raw <bytes> zstd <bytes>; tray total raw <bytes> zstd <bytes>`.

The size step of a slice, in this order:

1. Measure `dg` for linux-x64 with `native/tools/Dg.SizeReport` at HEAD and at the merge base with `origin/master`, both built in the same environment.
2. Add the line of the slice to this section with `dg spec append-section`. The delta of a pull request is the size at its HEAD minus the size at its merge base. The tray total is the delta of this pull request plus the last tray total of each earlier pull request of this bundle.
3. Rule 1: stop and report to the person when the tray total is more than 800000 bytes raw or 300000 bytes zstd.
4. Rule 2: stop when `dg` is larger than 18000000 bytes raw or 6800000 bytes zstd. No `Budget-Increase:` line passes this ceiling.
5. When a gate of `native/budgets` fails (the binary size, the memory of `dg --version` and of completion, or the daemon memory) and rules 1 and 2 pass, raise that entry to the measured value plus 1 percent and add the matching `Budget-Increase:` line to `## PR Notes`. The entry `tray-idle` is never raised above 20000000 bytes.

The plan for the 800000 bytes, as a guide and not as a gate: D-Bus client at most 250000; Wayland client about 100000; stub, lock and commands about 100000; model about 80000; rasterizer and ghost frames about 80000; glyph data at most 90000; login unit about 15000; settings routes about 55000; settings page at most 30000.

## PR Notes

No line yet. Slices write here what the pull request bodies must carry: each `Budget-Increase: <file>:<path> <old> -> <new> because <reason>` line, and the merge-order note about bundle 041.
Merge order (pull request 1): bundle 041 (pw.blood) changes the same config files, fixtures and docs/config.md. The pull request that merges second runs both fixture generators again after its rebase (native/tests/Dg.Core.Tests/Config/fixtures/generate.ts and native/tests/Dg.Config.Tests/fixtures/generate.ts) and merges no generated file by hand.

## Hand Check

The person runs this list on the reference desktop for `OPERATOR GATE 4`. The main loop writes one result line for each number: `pass`, `fail` with what was seen, or `not tested` with the reason. A result line holds no job name, no path and no token.

1. `dg tray` puts the ghost in the bar in 2 seconds or less.
2. The four pictures are the approved ones: gray and asleep with DeeGee stopped; looking left and right with DeeGee on; a swimming tail while a job runs; red, one shake, then still when DeeGee does not answer. The motion has the rates of the lines `Rate running:` and `Rate on:`.
3. With the reduce-motion setting of the desktop on (when the desktop has one), each picture is still. With `Keep the ghost still` on, each picture is still in 5 seconds or less, and the motion comes back when the switch is off again.
4. A left click opens the DeeGee panel under the bar near the ghost. Its border, its hard shadow and its text are sharp.
5. A click outside the panel closes it. Escape closes it. A second click on the ghost closes it.
6. With the keyboard only, and no click on the panel: Tab reaches each control that is not dim, the focused control has an outline, and Enter presses it.
7. Stop of DeeGee shows the confirm text `Running jobs stop and agent sessions end.` with the focus on `CANCEL`. Cancel changes nothing. Stop makes the ghost gray; while the stop runs, the panel says `STOPPING` and offers no forced stop. Start brings the ghost back.
8. Start, stop and restart of one job work from its line, and a click on its name shows its last log lines.
9. `OPEN BOARD` is dim with `no agent session` when no agent session runs, and opens the board when one runs.
10. `SETTINGS` opens the settings page. The choice `System` there makes the next click on the ghost open the menu of the bar. The choice `DeeGee` brings the panel back. The ghost process does not restart for either. The same link, opened a second time, shows the expired text.
11. A right click on the ghost opens the menu of the bar in both styles.
12. With a light color scheme of the desktop, the panel uses the light colors.
13. On a screen with scale 2 (when one exists), the panel is sharp.
14. A restart of the bar brings the ghost back in 2 seconds or less. A restart of the daemon keeps the ghost, and it shows the right state after each step.
15. After a newer dg version is installed, the ghost is that version within two polls and stays in the bar.
16. A second `dg tray` prints `already running` with a pid and exits.
17. After a logout and a login the ghost is in the bar (this needs the line `Graphical target: active`). After `Show the taskbar ghost` is turned off on the settings page, the ghost is gone and does not come back at the next login.
18. The main loop measures the tray, the bar and the compositor for 5 minutes in each of the states on and jobs running, as the spike did, and writes the lines `CPU final: on` and `CPU final: running` into `## Spike Results`. Both are inside the CPU budget of `## Scope`. When one is not, the main loop stops and reports to the person with both lines. The fix is the next step of the CPU ladder: a lower rate in `Render/GhostClips.cs` and in its contract test, as one more change on pull request 3. Then this item runs again.
19. After 10 minutes with the panel closed, the memory of the ghost is 20 MB or less.

Not verified by this bundle, because no such machine or state is at hand. Write a result when one exists: KDE Plasma; GNOME with the AppIndicator extension; Sway with swaybar; an X11 session; two screens with different scales; a desktop that does not start `graphical-session.target`; a daemon that the ghost started with no daemon login unit, after the tray unit stops.

How the criteria are proved: the acceptance criteria of slices 5, 6 and 8 that name a real desktop, a login or a real bar are proved by this list. Each other criterion of the Linux release is proved by a test that runs in CI with no display, with a private bus or a fake compositor. The items marked `[desktop]` in slice 2 are measured on the reference desktop by the slice agent after `OPERATOR GATE 1`. No other slice uses the live desktop.

## Follow-up Bundles

Two bundles follow the Linux release, in this order. Each one adds one `ITrayHost` under `native/src/Dg.Tray` and changes nothing in the model, the renderer or the settings page. Each one removes the `not built for this system yet` refusal for its system, turns the default for new desktop installs on there, and adds the login unit text and the two login switches for its system, which the Linux release shows as not available. Existing installs do not change. Each needs a real machine: CI can test the model, the renderer pictures and the argument lists, and it cannot test a real taskbar.

### taskbar_ghost_windows (the Windows release)

Outline:

- Spike first: the direct OS calls under NativeAOT (no COM), the CPU cost of the icon swap at the rates of the Linux release, and the size on win-x64 and win-arm64.
- Icon: `Shell_NotifyIconW` with `NOTIFYICON_VERSION_4`; identity by window handle and id, not by GUID; add the icon again on the `TaskbarCreated` message; picture swaps with `NIM_MODIFY` from the same `GhostFrames`.
- System style: a popup menu from `NativeMenu` (`TrackPopupMenuEx`, with the window in the foreground first); the confirm step as a message box.
- DeeGee panel: a borderless popup window at the icon rectangle (`Shell_NotifyIconGetRect`), with the pixels of `PanelLayout`; close when it loses the activation; keys mapped to the key set of `PanelController`.
- Scale from the DPI of the monitor, rounded up to 1, 2 or 3; light and dark from the taskbar theme; reduced motion from the animation setting of the system.
- Stop is always a forced stop on Windows, so the confirm text is always the forced one.
- Login start in the desktop session of the person, with its on and off switch for the settings page; one copy; after an update, start the new program and exit.

A real Windows machine must test: a restart of Explorer (`TaskbarCreated`); a DPI change, and two monitors with different DPI; the overflow area of Windows 11, where a new icon hides until the person drags it out; a light and a dark taskbar; SmartScreen on the first run; the login start in the desktop session of the person (a scheduled task or the `Run` key); the picture swaps with no dropped picture and inside the CPU budget; dark mode of the classic menu; a click outside the panel and outside the menu; the keyboard path to the icon (Win+B); a screen reader on the system style; an update while the ghost runs; Windows 10 and Windows 11.

### taskbar_ghost_macos (the macOS release)

Outline:

- Spike first: an executable with no app bundle that owns a status item; Objective-C calls under NativeAOT with explicit autorelease pools on arm64 and x64; the CPU cost of the picture swap; the size on osx-arm64 and osx-x64.
- Icon: `NSStatusItem` with a color picture (not a template picture) from the same `GhostFrames`, swapped by a timer.
- System style: `NSMenu` from `NativeMenu`; the confirm step as an alert.
- DeeGee panel: a borderless panel that does not activate the app, placed under the status item; close on a click outside; keys mapped to the key set of `PanelController`.
- Scale from the backing scale of the screen; light and dark from the appearance of the menu bar; reduced motion from the accessibility setting of the system.
- Login start: a LaunchAgent with `LimitLoadToSessionType` `Aqua`. That bundle adds the launchd text for a `Graphical` spec and the launchd form of the two login switches.
- Open question for that bundle: the Apple guidelines ask for a menu and not a custom panel under a menu bar item. The system style follows them; the DeeGee style does not.

A real Mac must test: that an executable with no app bundle can own a status item at all; Gatekeeper and the quarantine mark after an install by script; the ad hoc signature on Apple silicon; the LaunchAgent in the desktop session at login; the panel position under the item on a screen with a notch and on a second screen; a light, a dark and a tinted menu bar; the Objective-C calls on arm64 and on x64; the picture swaps inside the CPU budget; the reduce-motion and increase-contrast settings; a full-screen app, where the menu bar hides; VoiceOver on the system style; an update while the ghost runs.

## Main-Loop Decisions

The main loop decided these seven items on 2026-12-26. The person did not decide them and sees them at the plan gate. Each one can change before its slice is built. Item 1 cannot change after the gap release is out: that release fixes the key list of `[tray]`.

1. `tray.motion` (`full` or `still`, default `full`) is a key of `[tray]` from slice 1 on, with the switch `Keep the ghost still` on the settings page.
2. Too much CPU: the spike fixes the icon size and the two rates from measured numbers, in this order: a smaller icon, then half speed, then a still picture. At run time the tray guards only its own CPU use.
3. Text sharpness: the person accepts a type specimen at `OPERATOR GATE 2`, before any panel layout work.
4. Login start on a desktop where `graphical-session.target` is not active: `dg tray autostart install` refuses with a clear next step. There is no second mechanism.
5. Uninstall: no new command. The docs name `dg tray autostart remove`.
6. WSL: an install does not turn the ghost on.
7. A long stop: the menu shows `stopping` and never offers a forced stop in that time.

No item of this plan waits for an answer of the person. The person sees results at the four operator gates of `## PR Plan`.

## Assumptions

The foreman decided each `[ASSUMED]` item on 2026-12-26 from the code, the approved prototypes, the research notes and the slice reviews. The person did not decide them. Each one is cheap to change before its slice is built.

- [ASSUMED] A-1: on X11 and on GNOME the Linux release shows the system style only. A drawn panel there is later work.
- [ASSUMED] A-2: the panel uses the dark or the light colors of the prototype by the color scheme of the desktop, and dark when the desktop reports none. No setting selects it.
- [ASSUMED] A-3: the panel shows at most 12 jobs, in the order failed, running, waiting, stopped, and then a `+N more` line. The system menu lists each job.
- [ASSUMED] A-4: `Settings` is dim with `start DeeGee first` when DeeGee is not on. A click on `Settings` never starts the daemon.
- [ASSUMED] A-5: the switch `Show the taskbar ghost` starts and stops the ghost of the login unit at once, and not only at the next login. A ghost that a person started by hand keeps running.
- [ASSUMED] A-6: in the confirm view the focus starts on `CANCEL`, so Enter alone does not stop DeeGee. The prototype page put the focus on the action button.
- [ASSUMED] A-7: the poll runs each 5 seconds and each 2 seconds while the drop-down is open, and the problem state shows after two silent polls in a row.
- [ASSUMED] A-8: the baked text faces are Roboto and Roboto Mono (Apache 2.0), the first open faces in the font list of the prototype. The person sees the result at `OPERATOR GATE 2`.
- [ASSUMED] A-9: the texts that the prototype does not have: `No jobs yet.`, `No log lines yet.`, the reasons under a dim footer button, the restart confirm `Running jobs stop, agent sessions end, and enabled jobs start again.`, the forced confirm, `DeeGee did not stop in time.`, and the label and the help text of `Keep the ghost still`.
- [ASSUMED] A-10: `--no-autostart` and `DG_AUTOSTART=0` skip the ghost as well as the daemon unit; `--no-tray` skips only the ghost; `--cli-only` turns the ghost on, as it turns the daemon login start on.
- [ASSUMED] A-11: with more than one live agent session, `Open board` uses the first session that the daemon lists.
- [ASSUMED] A-12: the menu has no `Quit` line. The ghost ends by the off switch, by `dg tray autostart remove`, or with the desktop session.
- [ASSUMED] A-13: a scheduled job whose last run failed shows as waiting; its log shows the failure.
- [ASSUMED] A-14: the numbers that the person did not give: the CPU budget; the 20000000-byte memory limit (from the 15 to 20 MB that the person was told); the spike line of 450000 and 170000 bytes; the size guide of `## Size Ledger`; the 5-minute window of the CPU guard; the limits of 3 seconds for `GET /jobs` and of 250 seconds for a job stop request; the start limit of the tray unit (5 starts in 300 seconds); the limit of 5000000 bytes for `tray.log` (the value that the service logs have).
- [ASSUMED] A-15: three pull requests and one spike wave, as `## PR Plan` groups them.
- [ASSUMED] A-16: the settings link opens the page one time within 60 seconds, and the open page then works for 10 minutes. A reload of the page needs a new link from the ghost. The first plan had one code for 10 minutes; a code in the argument list of `xdg-open` must not live that long.
- [ASSUMED] A-17: the icon reads the color scheme as the panel does, and the ghost in the panel header follows the panel theme. A bar can be dark on a light desktop; the person sees the ghost sheet on a dark and on a light bar at `OPERATOR GATE 3`.
- [ASSUMED] A-18: `dg update` keeps a daemon login start that the settings page turned off. `dg install` run by hand turns it on again, as it does today.
- [ASSUMED] A-19: the daemon login switch works on systemd only in this release, and the settings page shows it as not available elsewhere.
- [ASSUMED] A-20: the item registers with the one watcher name `org.kde.StatusNotifierWatcher`, which each known tray host serves.

Settled by the person, and not open here: Linux first with the DeeGee panel and the system style; Windows, then macOS; the two approved prototypes; the ghost on by default for new desktop installs only, with an off switch; DeeGee starts at login, with a switch to turn that off; `Open board` dim with no session; a `Browser automation` section on the settings page, with the PHI `always allow` choice only in the dg popup.

Settled by the main loop, and not open here: the seven items of `## Main-Loop Decisions`; `[tray]` in `config.toml` with a gap release; the `missing` box; the confirm text without DG Phone; a forced stop of a silent daemon after a clear confirm.

## Review Fold

The 13 slice reviews of the first plan gave 139 findings. This plan holds 112 of them in full and 14 in part. 5 were rejected, 5 were open questions that the main loop settled, and 3 asked for no change. A finding id is `S<first-plan slice>-<number>`.

First-plan slices in each slice of this plan: 1 `config-tray-section` = 1; 2 `spikes` = 2 + 3; 3 `tray-core` = 4; 4 `render` = 5 + 6; 5 `linux-icon-menu` = 8; 6 `linux-panel` = 9; 7 `settings-api` = 7 + 10; 8 `page-install-docs` = 11 + 12 + 13.

Rejected in full or in part, with the reason:

- S1-2 (part): test added; code change rejected: `tray` alone is no known key in `knownKey` of both runtimes, so `dg config set tray` already fails before any write
- S1-5 (part): `dg config edit` is named in the docs row and the runbook; the gap tag stop on the tray-core slice is rejected: that slice only reads `[tray]`, and the tag protects the first writer
- S2-5 (reject): a second memory stop number adds a number nobody gave; 19000000 and 20000000 already bound the result
- S2-9 (part): portal reach is recorded; the `gsettings` fallback is rejected as a second source; the claim that no reduced-motion key exists is wrong: the portal specification lists `reduced-motion`
- S2-10 (reject): a gate in the middle of a slice cannot pause the wave runner; gate 1 stays before the slice
- S3-9 (reject): one build machine cannot prove other targets; a libc call that fails gives the system style in the panel slice
- S4-3 (part): `KillMode=process` goes into the tray unit (settings API slice); the environment contract is rejected: a child process gets the environment of the tray by inheritance, and the docs name the difference
- S4-8 (part): 3-second limits and the kept job list are in; the stale mark is rejected: no part of the panel shows it
- S5-5 (part): the two rates are data from the spike lines; a `MotionLevel` type with a run-time half step is rejected: the main loop left only a one-step guard at run time
- S6-1 (part): pixel probes from the CSS are in; the Playwright rectangle oracle is rejected: the prototype has browser fonts and two planned layout differences, so its rectangles are not an oracle
- S6-4 (part): the spike bakes and measures first; the automatic drop of accented letters is rejected: it changes what a person sees, so T-1 stops for the person
- S7-9 (part): the `dg-tray` pair and the missing-unit case are in; the launchd and Windows forms are rejected: no code of this bundle uses them (the switches are `unavailable` there)
- S8-2 (reject): each known tray host serves the `org.kde` watcher name; a second name is a second code path that no host needs, and a watcher with no host needs no code
- S9-5 (part): exactly one item after the change, and the wait is said as 5 seconds; a poll of the config file time each second is rejected as a second mechanism
- S9-6 (reject): `ConfigEdit` comes one slice later, so the test writes a two-line file; a still ghost has no effect on a panel that has no animation
- S9-9 (part): touch, scroll, cursor shape and a second seat are named as not handled; an output that leaves while the panel is closed has a test
- S10-12 (part): strict bodies are in; the race test with a second process is rejected as not repeatable, and the retry of `ConfigEdit` is tested through its seam
- S11-8 (part): the limit stays a budget of 25000 bytes with a stop rule; a limit that is set again from the secret page is rejected
- S12-9 (part): the `DG_HOME` test and the second-run test are in; the status command test is gone with the status call

Settled by the main loop:

- S2-2 (settled): main loop: the spike fixes the rates; at run time the tray guards only its own CPU
- S6-3 (settled): main loop: early specimen gate. The type spike makes the specimen, and gate 2 is before pull request 2
- S7-2 (settled): main loop: refuse with a clear next step; no second mechanism
- S8-3 (settled): main loop: the tray guards only its own CPU; one step to a still picture
- S12-3 (settled): main loop: no uninstall command; the docs name `dg tray autostart remove`. The report of a unit that was left behind is dropped too

Conflicts between slices that this fold settled: exit code 3 is only `not built for this system`; the Shift state comes from key codes and not from a modifier bit; the settings portal has a `reduced-motion` key; `Pixmap.ToSni()` is the one picture conversion; `Quit` is not an action; the confirm kind travels in the action; the link code is single-use and the page holds a token; an install that is not fresh does nothing for the ghost; `dg update` keeps a daemon login start that is off; the API rows and the page rows of `/settings` have one owner each.

What the trim from 13 slices to 8 gave up: a separate review unit for each of the two spikes, the two render parts, the login unit, the settings page, the install default and the docs; the run of the install default at the same time as the Linux host slices; a `dg:qa-code` reviewer on 10 slices (the `dg:wave` review of each slice stays); the docs agent as the writer of the docs (the docs step still checks them). Kept: `dg:security` on the two slices that had it (the owner token; the settings write path), and `dg:qa-perf` on the two slices that measure CPU and memory. Added: `dg:security` on the last slice, which holds the page token in the browser and the install path.
