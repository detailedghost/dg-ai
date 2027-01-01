# Architecture decision records

These records describe the implementation on master as inspected on 2026-10-16
through commit `5d0311b`. Dates record this documentation pass, not the date
of the original design. Records 0008 to 0019 describe channel review. They are Deprecated because channel review left dg.

## How the pieces fit

```mermaid
flowchart LR
    S["dg skills"] --> A["pkg/dg-agent"]
    E["pkg/extension"] <-->|"loopback /ws"| D["pkg/dg-daemon"]
    A -->|"/cli"| D
    D --> DB["daemon.db"]
    D --> CB["credentials.db"]
    A --> MB["memory.db - plain text"]
```

## Adding an ADR

Run `/dg:adr` to write a record and its agent decision. It stores each record in
`docs/adr/NNNN-kebab-title.md` with the next free four-digit number. Never reuse a
number. `dg-skills adr index` writes the list below.

Write a record when a skill adds a wire contract, frame type, store, table, state
file, trust boundary, secret path, process that writes outside `DG_HOME` or
pushes remotely, or a wider gate or allowlist. Flags, reaction choices, copy
changes, and bug fixes do not each need a record unless they change such a boundary.

- **Proposed:** the implementation is not yet on master.
- **Accepted:** the implementation is on master.
- **Deprecated:** removed; the record may link the record that covers what replaced it.
- **Superseded by NNNN:** replaced by a linked record.

Keep an Accepted Decision intact. To replace it, write a new record, link the
old record from its Context, and change the old Status to a linked
`Superseded by NNNN`. Correct factual errors and stale references explicitly;
do not silently recast an old decision as a different design.

Use repository-relative links to source evidence and a Mermaid flowchart or
sequence diagram. Use package names for software participants and label external
systems clearly. Keep deployment values and private machine inventories out of
this public repository. These records cover dg; machine-wide skill decisions
belong with their owning private tooling repository.

## Records

<!-- adr:index -->

### Automation

- [0013 — Pass error reports as data files](0013-untrusted-reports.md) — Deprecated
- [0014 — Automation opens drafts and never merges them](0014-draft-prs.md) — Deprecated
- [0015 — Normalize error providers behind a polling interface](0015-error-sinks.md) — Deprecated
- [0016 — Run dependency work in bounded windows with a cooldown](0016-scheduled-dependencies.md) — Deprecated
- [0017 — Isolate automation clones and guard recursive deletion](0017-clone-lifecycle.md) — Deprecated

### Channel review

- [0008 — Consume one resumable relay stream per chat](0008-relay-streams.md) — Deprecated
- [0009 — Serialize runner jobs across chats and task kinds](0009-serial-work.md) — Deprecated
- [0010 — Use an owner token and sender IDs for write-capable chat commands](0010-sender-gates.md) — Deprecated
- [0011 — Parse commands only from the sender’s own text](0011-sender-text.md) — Deprecated
- [0012 — Invoke runner CLIs with task-specific tool lists](0012-runner-boundaries.md) — Deprecated
- [0018 — Store channel-review state in the shared daemon database](0018-channel-review-state-in-daemon-db.md) — Deprecated
- [0019 — Pass review origin and model evidence across runner attempts](0019-review-execution-context.md) — Deprecated

### Installation

- [0001 — Skills-only install is a file copy](0001-skills-only-install.md)
- [0025 — Keep dg files in the per-OS layout](0025-per-os-layout.md)
- [0026 — Opt-in hooks that write tool settings](0026-opt-in-hooks.md)
- [0027 — Offer pinned third-party plugins as an opt-in install](0027-optional-third-party-plugins.md)
- [0032 — Ship one pinned Bun runtime and one minified bundle](0032-shared-runtime-bundle.md)
- [0036 — Move the legacy `~/.dg` through one layout module](0036-one-layout-module.md)

### Platform

- [0002 — The daemon owns durable sessions and work](0002-daemon-hub.md)
- [0003 — SQLite for daemon state; JSON for channel review](0003-storage-by-writer.md)
- [0020 — One `dg` command and binary that supervises channel review](0020-one-dg-command.md)
- [0043 — Run outside services under the daemon with a provisional service API](0043-outside-services.md)
- [0049 — One job model for services and scheduled jobs](0049-jobs.md)
- [0053 — Job sources and credentials](0053-job-sources-and-credentials.md)
- [0054 — One config.toml for dg](0054-one-config-toml-for-dg.md)
- [0055 — One dg program with flat commands](0055-one-dg-program-with-flat-commands.md)
- [0056 — Long-running dg processes run without the JIT](0056-long-running-dg-processes-run-without-the-jit.md)
- [0057 — Every dg command runs without the JIT](0057-every-dg-command-runs-without-the-jit.md)
- [0058 — dg moves to C# NativeAOT in stages](0058-dg-moves-to-c-nativeaot-in-stages.md)
- [0059 — dg plugins are built in or external with one transport contract](0059-dg-plugins-are-built-in-or-external-with-one-transport-contract.md)
- [0067 — The phone listener runs native](0067-the-phone-listener-runs-native.md)
- [0068 — dg track polls status pages with no AI](0068-dg-track-polls-status-pages-with-no-ai.md)
- [0069 — The native phone listener runs roster exchange](0069-the-native-phone-listener-runs-roster-exchange.md)
- [0070 — The daemon runs native](0070-the-daemon-runs-native.md)
- [0080 — Bun and native phone show the same room rows of other agents](0080-bun-and-native-phone-show-the-same-room-rows-of-other-agents.md)
- [0082 — Phone completes its move to C#](0082-phone-completes-its-move-to-c.md)

### Security

- [0004 — Require origin and capability checks on loopback](0004-loopback-pairing.md)
- [0005 — Encrypt secret fields with a wrapped data key](0005-field-encryption.md)
- [0006 — Separate credential storage and prefix-scoped service grants](0006-credential-store.md)
- [0007 — Keep deployment values out of the public repository](0007-private-configuration.md)
- [0052 — aws-sm db secrets resolve only through an asm-exec re-run of the CLI](0052-aws-sm-db-secrets-resolve-only-through-an-asm-exec-re-run-of-the-cli.md)
- [0061 — dg plugin admission is signed, and plugin tokens stay off plain TCP](0061-dg-plugin-admission-is-signed-and-transport-bound.md)
- [0071 — One dg.db holds config, credentials and state, with field encryption and an age post-quantum key](0071-one-dg-db-with-field-encryption-and-an-age-post-quantum-key.md)
- [0073 — dg links age libraries and runs no age program](0073-dg-links-age-libraries-and-runs-no-age-program.md)

### Skills

- [0021 — Relay `--ext` scrape and plant through the daemon instead of Downloads](0021-proto-daemon-relay.md)
- [0022 — Keep Proton filters in one declared file](0022-proton-filter-policy.md)
- [0023 — Review finished work round by round on a local board](0023-verify-local-review.md)
- [0024 — Host SMS provider commands on dg-skills](0024-ssms-on-dg-skills.md)
- [0028 — Run every skill locally and make the extension opt-in with `--ext`](0028-local-default-extension-opt-in.md)
- [0029 — Accept the WSL remote-debugging port for the local demo player](0029-local-demo-player-wsl-debug-port.md)
- [0030 — Share the tour UI and play demos in a local player](0030-shared-tour-ui-and-local-player.md)
- [0031 — Serve the chat and board pages from the daemon on loopback](0031-loopback-pages.md)
- [0033 — Gate verify on the layout of the accepted prototype](0033-accepted-prototype-layout-gate.md)
- [0034 — Send images over the phone as encrypted files](0034-phone-image-messages.md)
- [0035 — Drive the real browser with `pw --ext` behind a per-call approval](0035-pw-ext-real-browser.md)
- [0037 — One browser relay for inbox, proto and pw-ext](0037-one-browser-relay.md)
- [0038 — Reduce the extension to pairing and tab control](0038-extension-pairing-only.md)
- [0039 — Pair the browser with no code and no human step](0039-zero-touch-pairing.md)
- [0040 — Record local demos with a Node recorder](0040-local-demo-recorder.md)
- [0041 — pw --ext: user-approved, time-boxed unmask](0041-pw-ext-unmask.md)
- [0042 — thrash: review from a scratch checkout of the PR head](0042-thrash-review-checkout.md)
- [0044 — pw --ext: answer page dialogs with a shim in agent tabs](0044-pw-ext-dialogs.md)
- [0045 — pw --ext: an "Agent is driving" banner with Stop, and a site allowlist per session](0045-pw-ext-driving-banner-and-sites.md)
- [0046 — Web MCP approvals apart from pw --ext browser control](0046-webmcp-approvals-apart-from-pw-ext.md)
- [0047 — Web MCP area approval class](0047-webmcp-area-approval-class.md)
- [0048 — Outlook mail Web MCP tools over OWA service calls](0048-outlook-mail-webmcp-tools.md)
- [0050 — Fold browser skill into pw](0050-fold-browser-skill-into-pw.md)
- [0051 — pw --ext: read the network calls of an agent tab, shape first](0051-pw-ext-network.md)
- [0060 — dg pw picks its browser per call, and the extension gains 24 verbs behind new safety rules](0060-pw-auto-mode-and-ext-verbs-for-the-real-browser.md)
- [0062 — pw --ext reaches iframes, and fills a password from a stored credential the agent never sees](0062-pw-ext-iframes-and-fill-from-a-stored-credential.md)
- [0063 — pw --ext sends trusted input through the debugger, behind a per-call flag and an approval](0063-pw-ext-trusted-input-through-the-debugger.md)
- [0064 — pw --ext keeps one tab group per folder and agent name, in the active window](0064-pw-ext-keeps-one-tab-group-per-folder-and-agent-name-in-the-active-window.md)
- [0065 — Site and Web MCP prompts offer Scope and Remember, and the person can revoke](0065-site-and-web-mcp-prompts-offer-scope-and-remember-and-the-person-can-revoke.md)
- [0066 — The stat ledger is one SQLite file per user](0066-the-stat-ledger-is-one-sqlite-file-per-user.md)
- [0072 — pw --ext closes an agent tab group at session end and after an hour idle](0072-pw-ext-closes-an-agent-tab-group-at-session-end-and-after-an-hour-idle.md)
- [0074 — dg snipe runs a saved shop recipe in the real browser and buys once under a limit](0074-dg-snipe-runs-a-saved-shop-recipe-in-the-real-browser-and-buys-once-under-a-limi.md)
- [0075 — pw --ext refuses count and a framed PHI screenshot, and Revoke drops values approvals](0075-pw-ext-refuses-count-and-a-framed-phi-screenshot-and-revoke-drops-values-approva.md)
- [0076 — pw refuses lookups by text or value on a PHI site, in ext and local mode](0076-pw-refuses-lookups-by-text-or-value-on-a-phi-site-in-ext-and-local-mode.md)
- [0077 — PHI capture is blocked by default and only the person can allow it in the popup](0077-phi-capture-is-blocked-by-default-and-only-the-person-can-allow-it-in-the-popup.md)
- [0078 — dg's own browser does not open a site from the PHI list](0078-dg-own-browser-does-not-open-a-site-from-the-phi-list.md)
- [0079 — The person can allow one listed site in dg's own browser and decides on shared logins](0079-the-person-can-allow-one-listed-site-in-dgs-own-browser-and-decides-on-shared-logins.md)
- [0081 — dg snipe stops at the Shop Pay review page and prints a notice before each run](0081-dg-snipe-stops-at-the-shop-pay-review-page-and-prints-a-notice-before-each-run.md)
- [0083 — pw uses Blood Browser first for a headless scratch open and falls back to Chromium one time](0083-pw-uses-blood-browser-first-for-a-headless-scratch-open-and-falls-back-to-chromi.md)
