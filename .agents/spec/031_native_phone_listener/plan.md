---
feature: "C# stage 2, part 1: the phone listener in C#"
feature_snake_case: native_phone_listener
date: "2026-12-08"
version: "1.0"
status: draft
current_slice: 7
pr_strategy: single
slices:
  - id: 1
    name: "crypto"
    depends_on: []
    files: ["native/Dg.slnx", "native/Directory.Packages.props", "native/src/Dg.Phone/Dg.Phone.csproj", "native/src/Dg.Phone/Crypto/**", "native/tests/Dg.Phone.Tests/Dg.Phone.Tests.csproj", "native/tests/Dg.Phone.Tests/Crypto/**", "scripts/phone-fixtures.ts", "pkg/common/fixtures/phone/nip44/**"]
    agents:
      primary: dg:csharp
      confidence: high
      qa:
        - dg:security
  - id: 2
    name: "wrap"
    depends_on: [1]
    files: ["native/src/Dg.Phone/Nostr/**", "native/tests/Dg.Phone.Tests/Nostr/**", "pkg/common/fixtures/phone/wraps/**", "pkg/dg-agent/__tests__/phone/native-fixtures.spec.ts", "scripts/phone-fixtures.ts"]
    agents:
      primary: dg:csharp
      confidence: high
      qa:
        - dg:security
  - id: 3
    name: "store-keys-pid"
    depends_on: [2]
    files: ["native/src/Dg.Phone/Store/**", "native/src/Dg.Phone/Keys/**", "native/src/Dg.Phone/Listener/Pid*.cs", "native/src/Dg.Phone/Listener/Lock*.cs", "native/tests/Dg.Phone.Tests/Store/**", "native/tests/Dg.Phone.Tests/Keys/**", "native/tests/Dg.Phone.Tests/Listener/Pid*.cs", "native/tests/Dg.Phone.Tests/Listener/Lock*.cs", "pkg/common/fixtures/phone/db/**", "native/Directory.Packages.props", "native/src/Dg.Phone/Dg.Phone.csproj", "scripts/phone-fixtures.ts"]
    agents:
      primary: dg:csharp
      confidence: high
      qa:
        - dg:dba
  - id: 4
    name: "relay"
    depends_on: [3]
    files: ["native/src/Dg.Phone/Relay/**", "native/tests/Dg.Phone.Tests/Relay/**"]
    agents:
      primary: dg:csharp
      confidence: high
      qa:
        - dg:qa-perf
  - id: 5
    name: "receive"
    depends_on: [4]
    files: ["native/src/Dg.Phone/Receive/**", "native/tests/Dg.Phone.Tests/Receive/**"]
    agents:
      primary: dg:csharp
      confidence: high
      qa:
        - dg:qa-code
        - dg:security
  - id: 6
    name: "hook-files-route"
    depends_on: [5]
    files: ["native/src/Dg.Phone/Hook/**", "native/src/Dg.Phone/Files/**", "native/src/Dg.Phone/Vault/**", "native/src/Dg.Phone/Listener/**", "native/src/Dg.Phone/PhoneServiceCollectionExtensions.cs", "native/src/Dg.Cli/**", "native/tests/Dg.Phone.Tests/Hook/**", "native/tests/Dg.Phone.Tests/Files/**", "native/tests/Dg.Phone.Tests/Listener/**", "native/tests/Dg.Parity.Tests/**", "native/tests/Dg.Routing.Tests/**", "native/budgets/**", "scripts/native-routes.ts", "scripts/native-ram-budget.ts", ".github/workflows/native.yml", ".github/workflows/release.yml", "docs/phone*.md", "docs/adr/**", ".agents/decisions/**"]
    agents:
      primary: dg:csharp
      confidence: high
      qa:
        - dg:qa-code
        - dg:qa-devops
  - id: 7
    name: "release-sqlite-sidecar"
    depends_on: [6]
    files: [".github/workflows/release.yml", "pkg/skills-cli/bootstrap.sh", "pkg/skills-cli/bootstrap.ps1", "pkg/skills-cli/src/install/**", "pkg/skills-cli/__tests__/install-front-door.spec.ts", "pkg/skills-test/__tests__/release-workflow.spec.ts", "pkg/skills-test/__tests__/native-phone-smoke.spec.ts", "scripts/native-phone-smoke.ts", "docs/phone.md", "docs/install.md", "docs/DEVELOPER.md", "docs/adr/0066-the-phone-listener-runs-native.md", ".agents/decisions/0066-the-phone-listener-runs-native.md"]
    agents:
      primary: dg:devops
      confidence: high
      qa:
        - dg:security
        - dg:qa-devops
execution:
  profile: balance
permissions:
  run_commands: true
  git_push: true
  gh_pr_create: true
  auto_cleanup_worktree: true
  slice_commits: true
  housekeeping_commit: true
---

# C# stage 2, part 1: the phone listener in C#

## Purpose
Port the always-on phone listener (dg agent phone listen) from Bun to C# NativeAOT under native/src/Dg.Phone, routed by the front door on by default with a Bun fallback. This cuts the listener RAM from 43-55 MB to about 12-19 MB. It is the first part of stage 2 of the staged C# port (spec 027, ADR 0058); the daemon follows in later bundles.

## Scope
### Included
- Relay loop: subscription kinds 1059 and 21059, catch-up, cursor, ping, reconnect backoff, jittered probe and resubscribe
- NIP-44 v2, NIP-59 and NIP-17 receive with schnorr checks; hand-written ChaCha20 (RFC 8439)
- Admission (contacts, number secret, invites, key move), threads (classify, hold, drop, caps), notices
- phone.db writes at schema v10 only; listener.pid and listener.lock; key and admission watch
- Receipts, ping answers, presence beats, rosters, image fetch and serve, vault key refresh
- The --on-message hook runner and the 30-minute sweep
- Gate: DG_PHONE_NATIVE=0 or [phone] native = false routes to the Bun listener; NotNative fallback when phone.db is not v10 or a legacy migration is pending
- Shared golden fixtures in pkg/common/fixtures/phone made by scripts/phone-fixtures.ts with --check
- CI on 6 RIDs, listener RAM budget gates, release smoke for the opt-out, docs and ADR 0066
### Excluded
- Every other phone command (say, text, invite, accept, open, status and the rest)
- The daemon
- Any phone.db schema change
- Any wire format change

### Slice 1 — crypto

#### Engineering
- [ ] Create Dg.Phone and Dg.Phone.Tests projects, add them to Dg.slnx, add NBitcoin.Secp256k1 4.0.4 to central packages
- [ ] ChaCha20 per RFC 8439 with its test vectors
- [ ] NIP-44 v2 conversation key (ECDH + HKDF-SHA256), message keys, padding, encrypt and decrypt with HMAC-SHA256
- [ ] Schnorr sign and verify (BIP-340), event id hashing (canonical JSON array), bech32 nsec and npub
- [ ] scripts/phone-fixtures.ts with --check writes pkg/common/fixtures/phone/nip44 vectors from nostr-tools and the upstream NIP-44 vector set

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [ ] Nip44.Decrypt(conversationKey, payload) returns the plaintext for every valid vector
- [ ] Nip44.Encrypt with a fixed nonce gives the vector payload byte for byte
- [ ] A bad MAC, an unknown version byte, or bad padding throws NostrCryptoException with a fixed reason string
- [ ] ChaCha20 matches RFC 8439 section 2.4.2 and A.2 vectors
- [ ] Schnorr verify accepts BIP-340 vectors and rejects altered ones; event id matches nostr-tools getEventHash for fixture events
- [ ] bun scripts/phone-fixtures.ts --check exits 0 on committed fixtures and 1 when a fixture is stale

#### Acceptance Criteria
- [ ] dotnet test passes for Dg.Phone.Tests on linux-x64 and the NativeAOT publish has no IL warnings

### Slice 2 — wrap

#### Engineering
- [ ] Event model with STJ source generation; NIP-59 unwrap (kind 1059, 21059 relabel for beats only), seal kind 13 with signature check, rumor.pubkey == seal.pubkey
- [ ] Key pick by the wrap p tag before any decrypt
- [ ] NIP-59 wrap and seal for the send paths the listener uses (receipts, beats, probe, roster, ping answers)
- [ ] Fixture script writes golden wraps for valid cases and each reject reason

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [ ] Unwrap(wrap, keys) returns the same rumor JSON nostr-tools produced for each valid golden wrap
- [ ] Each invalid golden wrap is rejected with its named reason
- [ ] A wrap made by C# (fixture) unwraps in nostr-tools in native-fixtures.spec.ts

#### Acceptance Criteria
- [ ] Golden wraps round-trip in both directions between C# and nostr-tools

### Slice 3 — store-keys-pid

#### Engineering
- [ ] Microsoft.Data.Sqlite 11.0.0: open phone.db with WAL, synchronous NORMAL, foreign_keys, busy_timeout 5000, secure_delete; refuse user_version other than 10 with a NotNative signal
- [ ] Typed writers for every table the listener writes, settings stored as JSON
- [ ] IKeySource: file nsec rows, and the credential store over the daemon /cli WebSocket with the phone-friend.token grant
- [ ] listener.pid JSON with the same fields; listener.lock claim by hard link with exclusive-create fallback and stale takeover

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [ ] For each db fixture input, the rows C# writes equal the rows the Bun store writes
- [ ] A phone.db with user_version 9 or 11 yields NotNative and writes nothing
- [ ] The pid file C# writes is accepted by Bun isListenerArgs and the drift check (no stale flag for the same version and keys)
- [ ] A second claim exits; a stale lock from a dead pid is taken over

#### Acceptance Criteria
- [ ] Bun phone status reads a C#-written pid file as a live, not stale listener

### Slice 4 — relay

#### Engineering
- [ ] IRelayPool over ClientWebSocket: REQ, EVENT, EOSE, OK, CLOSED; wrap signature check on arrival
- [ ] Ping, reconnect backoff 10/10/10/20/20/30/60 s, resubscribe with since
- [ ] Subscription filter kinds 1059 and 21059, p tags of every own key, since = max(0, cursor - 2d - 1h, now - 7d)
- [ ] Catch-up query with 8 s wait, rumor-time sort, multi-pass admit; cursor written after each batch and live event
- [ ] Jittered 2-5 min self-probe to one relay, round robin, 3 s wait, resubscribe and catch-up on a miss

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [ ] Against an in-process fake relay: catch-up delivers stored events once, in rumor-time order
- [ ] A dropped socket reconnects on the backoff schedule and resubscribes with since
- [ ] A probe that is accepted but not echoed triggers resubscribe and catch-up; logs heartbeat, resubscribe or probe-failed with no message text

#### Acceptance Criteria
- [ ] The relay loop runs against the fake relay with no leaked sockets or threads

### Slice 5 — receive

#### Engineering
- [ ] Admission: 7 day and 5 minute window, known contact, number secret with key move, live invite consumed, constant-time compare, rumor kinds 14, 15, 25015-25018
- [ ] Threads: classify, 16 member cap, drop and hold rules, held caps 5 per sender and 50 total, held notice row, #slug handle
- [ ] Local notice rows, last_seen, contact markers
- [ ] Receipts kind 25016 (up to 32 e tags), ping answer rate limit 10 then 10 busy per minute, presence beats to 16 contacts with 21059 reject filter, roster 25018 replies, offers and flush

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [ ] Each behavior named in listener.spec.ts, receive.spec.ts, thread-live.spec.ts, presence.spec.ts and roster.spec.ts has a C# test with the same rows and the same sends
- [ ] A stranger without a secret is dropped; a stranger with a live invite becomes a contact and the invite is consumed

#### Acceptance Criteria
- [ ] The receive pipeline writes the same phone.db rows as Bun for the shared fixture events

### Slice 6 — hook-files-route

#### Engineering
- [ ] Hook runner: oldest unread first, skip sender phone and pending image rows, stdin JSON shapes for direct and thread messages, 30 s default timeout, backoff 5/30/120/300 s, 5 attempts
- [ ] 30-minute sweep (stuck hooks, prune, vault refresh), 5 s key and admission watch
- [ ] Image fetch and serve through wormhole-william with AES-256-GCM and sha256 checks; vault period key refresh
- [ ] Register agent phone listen through AddPhone(); gate DG_PHONE_NATIVE and [phone] native; NotNative fallback cases
- [ ] Parity tests through FrontDoorHost; native.yml phone tests on 6 RIDs and listener RAM gates; release.yml smoke for DG_PHONE_NATIVE=0; size budget increase with a Budget-Increase line
- [ ] Docs and ADR 0066 linked to 0058

#### Testing Criteria
##### Contracts
- [ ] ### Contracts
- [ ] dg agent phone listen runs the C# listener when roster exchange is off and libe_sqlite3 loads beside dg, and dg-core when DG_PHONE_NATIVE=0, [phone] native = false, DG_FRONT=0, roster exchange is on (the default), or any other NotNative condition. Met for a release install with roster exchange off (slice 7). Not met as "by default": a default install runs dg-core because roster exchange is on (see Open after slice 6)
- [ ] The hook gets the same stdin JSON as the Bun hook for each fixture message; failure backoff and the 5 attempt stop match
- [ ] Native and Bun listeners write the same rows for the same fixture events (parity)
- [ ] Route parity test passes with the new route

#### Acceptance Criteria
- [ ] On an install with roster exchange off and libe_sqlite3 beside dg, phone open starts the C# listener, a message arrives and is shown by voicemail, and a receipt goes back. Met by the slice 7 release smoke on the packaged layout when roster exchange is off. Not met on a default install (see Open after slice 6)

### Slice 7 — release-sqlite-sidecar

#### Engineering
- [x] release.yml publishes the SQLite library of each RID as `dg-sqlite-<rid>.<ext>` next to `dg-front-<rid>`, uncompressed, and SHA256SUMS lists it
- [x] bootstrap.sh, bootstrap.ps1 and the TS installer fetch it only after the front door runs, check it against SHA256SUMS and place it beside dg under its load name; a failed fetch or check prints one line and never fails the install
- [x] On Windows the install hard links e_sqlite3.dll next to the dg.exe launcher, the way it links dg-core.exe
- [x] Release builds carry the package version in the binary (already done by `-p:Version`; no change to release-version.ts), so listener.pid has the version Bun's drift check expects
- [x] release.yml runs the native listener from the packaged layout with no dg-core beside it; the DG_PHONE_NATIVE=0 smoke stays
- [x] ADR 0066 and the docs no longer say that releases run the Bun listener for lack of the library

#### Testing Criteria
##### Contracts
- [x] A library with a wrong or missing SHA256SUMS entry, or that cannot be downloaded, is never placed and the install finishes with the front door in place
- [x] No library is requested when the front door fails its check or DG_FRONT=0
- [x] native-phone-smoke.ts fails when the version in listener.pid differs or when the front door falls back to dg-core, and passes on the published linux-x64 layout reached through the bin/current and launcher links

#### Acceptance Criteria
- [ ] A release install with roster exchange off starts the C# listener (needs a CI release run on all 6 RIDs)

## Slice Summaries
Slice 1 (crypto): Dg.Phone and Dg.Phone.Tests added. ChaCha20, NIP-44 v2, BIP-340 Schnorr, event id and bech32 pass 36 tests against fixtures in pkg/common/fixtures/phone/nip44. scripts/phone-fixtures.ts --check guards them. NativeAOT publish had no IL warnings with Dg.Phone referenced.
Slice 2 (wrap): Dg.Phone.Nostr adds NostrEvent (STJ source generation, a JSON.parse-like reader, a writer in JSON.stringify key order), Nip59.PickKey and Unwrap (named rejections, kind 21059 opens beats only), and GiftWrapper for receipts, beats, probe, rosters and ping answers. Dg.Phone.Tests has 219 tests (157 new).
wraps/unwrap.json holds 27 valid and 43 reject golden rows, run through the real classifyIncoming by native-fixtures.spec.ts. wraps/build.json holds six wraps that C# reproduces byte for byte from fixed seeds. A NativeAOT publish of an app that uses the code had no IL warnings.
Slice 3 (store-keys-pid): Dg.Phone now holds PhoneDb (Microsoft.Data.Sqlite, user_version gate returns NotNative before any write), PhoneStore, KeyStore plus GrantCredentialStore over the daemon /cli socket, PidFile, and LockClaim with hard-link claim and stale takeover.
Golden fixtures in pkg/common/fixtures/phone/{db,listener} come from the real Bun store and pid builder; C# replays them row for row, and a new Bun spec reads the C# pid shape as a live, not stale listener.
Open for slice 6: ship the libe_sqlite3 sidecar (slice 7), stamp the native binary version so the pid version matches Bun (release builds already do, via -p:Version), and fall back to Bun when a number key row is missing.
Slice 4 (relay): Dg.Phone.Relay adds RelayPool over ClientWebSocket (REQ, EVENT, EOSE, OK, CLOSED, wrap signature check on arrival, ping, 10/10/10/20/20/30/60 s reconnect that resubscribes with since) and RelayLoop (8 s catch-up in rumor-time order, cursor writes, jittered 2-5 min round-robin self-probe that resubscribes and catches up on a miss). Dg.Phone.Tests has 182 relay tests over an in-process fake relay and a fake clock; relay/since.json and relay/liveness.json come from the real since.ts and livenessDelayMs.
For slice 5: implement IInboxPipeline and ICatchUpSession. AdmitLive must return Known for own probes, and admission must be idempotent per wrap id, because a resubscribe can deliver one wrap both live and in catch-up (same as the TypeScript listener). AdmitPasses is ported but has no production caller until then.
Open: Dg.Cli does not reference Dg.Phone yet, so the CLI AOT publish does not compile this code. A scratch NativeAOT console that reached the pool, loop, probe and publisher had no IL warnings and ran.
Slice 5 (receive): Dg.Phone/Receive holds admission, threads, presence receipts and pings, and roster apply and push behind IInboxPipeline. 7 Bun runListener scenarios and rules.json pin rows, sends and log lines. PHI vault, agent discovery, hook and file requests stay closed seams for slice 6.
Slice 6 (hook-files-route): hook runner, wormhole image transfer, PHI vault and the listener runner now run natively. dg agent phone listen runs natively behind DG_PHONE_NATIVE, [phone] native and DG_FRONT when every precondition holds, and falls back to dg-core on any unmet one (non-strict argv, no v10 phone.db or SQLite library, no store key, roster on, another live listener). Roster exchange is on by default and agent discovery is not ported, so a default install runs dg-core.
The native listener measures 22.2 MB peak RSS and 44 ms to ready. dg grows from 4,630,152 to 9,620,768 bytes and the front door gains 3.7 MB RSS and about 1.2 ms; budgets are raised with Budget-Increase lines.
The 12 to 19 MB goal in the Purpose is missed. A ready listener against a stub relay holds about 21.8 MB: 8.3 MB of dg code and data pages, 5.6 MB of heap and relocated data, 3.7 MB of OpenSSL (loaded by the managed crypto calls, and by any wss relay anyway), 1.0 MB of libe_sqlite3, and 2.3 MB of libc, libm and the loader. The 5.6 MB of heap and relocated data is not broken down further.
The suspects named in review are small: secp256k1 is 0.09 MB of code, libe_sqlite3 is 1.0 MB resident, and each relay connection holds a 16 KB read buffer. GC settings (non-concurrent, gen0 size, gen0 budget, conserve memory) moved the peak by less than 0.2 MB.
Registering the phone command lazily left the front door at 10.8 MB, and a build without Dg.Phone measured 7.17 MB, so the front door cost comes from linking Dg.Phone, not from running AddPhone. libe_sqlite3 and OpenSSL are not loaded by dg --version.
native.yml gates the fixtures and the listener RAM and routing cases, release.yml smokes the opt-out, and ADR 0066 links ADR 0058.
Open after slice 6: the native listener did not run on a default install or a release install. Roster exchange is on by default and needs agent discovery (names.ts, the roster.ts discovery and the agent key creation), which is not ported. Release assets shipped dg-front-<rid> as one file with no libe_sqlite3, so the open fell back to dg-core. Slice 7 ships the library, so a release install with roster exchange off now runs native; the "by default" contract stays unmet until agent discovery moves.
Owner decision after the cross-slice review, made after slice 6: C (sidecar only, one binary, raised budgets stay), built in slice 7. The options as put to the owner: the front door release is one file per RID today. A: keep it, accept about 3.7 MB more peak RSS on every hook call, and releases keep the Bun listener. B: a follow-up bundle with a separate dg-phone binary plus the libe_sqlite3 sidecar; it fixes both findings (the build without Dg.Phone measured 7.17 MB), it changes release.yml, release-patches.yml, bootstrap.sh, bootstrap.ps1, the TS installer and the release specs, and it needs a new ADR that supersedes 0066. C: sidecar only, which fixes the dead listener and leaves the RSS cost. D: build SQLite from its source into the front door as a static library; it fixes the dead listener with no installer change and keeps one file per RID, but it adds a C compile step on all 6 RIDs, adds size to the front door and is untested here.
Measured on linux-x64 for this review, 20 runs, one machine: dg is 9,662,992 bytes; version 10.79 MB and 3.63 ms; completion 11.27 MB and 5.16 ms; hooks 11.34 MB and 4.65 ms; listener 22.33 MB and 48 ms to ready. The review compares two p50 ceilings (hooks 6.71 to 11 ms), not two measurements. The ceilings moved 3.61 ms (version), 3.59 ms (completion) and 4.29 ms (hooks) for a stated start cost of 1.2 ms. Commit 77885caa measured version at 2.07 and then 3.3 ms against ceilings of 5.39 and 9 ms, a margin of 2.6x and then 2.7x; no master dev machine value is on record for hooks or completion, so the slack of those two ceilings is unchecked. No ceiling changed. The idle smaps split of dg hooks run (10.97 MB total) is 5.79 MB file-backed pages of dg (3.71 MB code, 1.95 MB read-only data, 0.13 MB data), 2.62 MB anonymous (hydrated data and heap) and 2.34 MB libc, libm and the loader.
Ruled out this round: IlcDehydrate=false (binary 13.1 MB, version 12.39 MB, completion 12.79 MB, hooks 12.73 MB, listener 23.9 MB, so worse); OptimizationPreference=Size is already set; SQLitePCLRaw.lib.e_sqlite3 2.1.11 ships a static e_sqlite3.a only for browser-wasm, so a desktop static link means compiling SQLite from source (option D). Dg.Phone really uses the rooted ClientWebSocket, ProcessStartInfo and SqliteConnection, so none of them is unused.
Verified on linux-x64: the published dg copied alone, with no libe_sqlite3, in an otherwise eligible home exits 127 with the dg-core line and does not crash. native-ram-budget.ts runs that scenario ("no SQLite library beside dg") in native.yml on Linux and macOS; it skips every fallback check on Windows, so the missing e_sqlite3.dll path on win-x64 and win-arm64 has no test. A release smoke that asserts native listen does not fall back had to wait for the sidecar; slice 7 adds it.

Slice 7 (release-sqlite-sidecar): the owner kept one `dg` binary and the raised budgets, and chose to ship `libe_sqlite3` per RID now. release.yml names it `dg-sqlite-<rid>.so|.dylib|.dll` beside `dg-front-<rid>`; it is not compressed, and SHA256SUMS covers it because the checksum step runs over all of dist. release-patches.yml needed no change: it only builds `.zpatch` files from the `.zst` programs, and the library is not patched.
bootstrap.sh, bootstrap.ps1 and `installCompiled` fetch it only after the front door passes its version check, check it against SHA256SUMS (no entry means no download), and place it beside dg as `libe_sqlite3.so`, `libe_sqlite3.dylib` or `e_sqlite3.dll`. Any failure prints one line, keeps the front door and finishes the install, so the Bun listener keeps working. Running the installer again on an installed version that has a front door and no library fetches it again (a `dg update` run by a `dg` that predates the asset installs no library, so the next `dg install` adds it; this also covers a transient fetch failure). On Windows `writeDgLink` and bootstrap.ps1 hard link `e_sqlite3.dll` next to the `dg.exe` launcher, because the loader looks beside the process path.
Version stamp: already done. release.yml publishes with `-p:Version="$VERSION"`, `VersionCommand.Current()` feeds the pid file, and a publish with `-p:Version=9.9.9` wrote `"version":"9.9.9"` in listener.pid. release-version.ts is unchanged.
`scripts/native-phone-smoke.ts` runs in build-front on all 6 RIDs. It lays out `bin/<v>/dg` plus the library with no dg-core, reaches it through `bin/current` and a launcher link (hard links on Windows), seeds a v10 phone.db and the stubs, and fails unless listener.pid appears with the release version and the launched process id and the listener exits 0 on SIGTERM. On Linux and macOS a control run without the library must exit 127 with the dg-core line. Verified locally on linux-x64 with a real NativeAOT publish; the other 5 RIDs and the workflow run only in CI.
No budget moves in this slice, so it carries no new Budget-Increase line.
Still open: a default install runs dg-core because roster exchange is on by default and agent discovery is not ported (next bundle). The owner decision A to D above is closed: C, with one binary.

## Agent Notes

## Issues Remediation

## Code Structure

New projects native/src/Dg.Phone and native/tests/Dg.Phone.Tests. Packages: NBitcoin.Secp256k1 4.0.4 (ECDH, schnorr), Microsoft.Data.Sqlite 11.0.0. ChaCha20 hand-written per RFC 8439 (R14); HKDF and HMAC from System.Security.Cryptography. The command registers through AddPhone() in CompositionRoot.cs as the words 'agent phone listen'; Route picks it up from DI. Reuse Dg.Core DgPaths, ProcessEnvironment, OutputWriter, HookProcess, and Dg.Config for the gate. Test seams: IRelayPool (fake like fake-pool.ts), IClock, IKeySource. Shared golden fixtures in pkg/common/fixtures/phone made by scripts/phone-fixtures.ts with --check; Bun specs and C# tests both read them. NotNative fallback when phone.db user_version is not 10 or a legacy phone-friend migration is pending, so C# never migrates phone.db. Gate: DG_PHONE_NATIVE=0 or [phone] native = false, same precedence as front.enabled.

## Runbook

none - no new operational procedure; the DG_PHONE_NATIVE opt-out is documented in the phone docs.
