---
feature: "Native age: linked libraries in place of the age program"
feature_snake_case: native_age
date: "2026-12-20"
version: "1.0"
status: in-progress
pr_strategy: single
slices:
  - id: 1
    name: "adr-linked-age"
    depends_on: []
    files: ["docs/adr/0073-*.md", "docs/adr/0071-*.md", "docs/adr/toc.md", ".agents/decisions/0073-*.md", ".agents/decisions/0071-*.md", ".agents/decisions/README.md", ".agents/spec/033_single_dg_db/plan.md"]
    agents:
      primary: dg:lore
      confidence: high
      complexity: low
      qa: [dg:security]
  - id: 2
    name: "age-ops-contract"
    depends_on: []
    files: ["pkg/dg-daemon/package.json", "bun.lock", "pkg/dg-daemon/src/dgdb/age.ts", "pkg/dg-daemon/src/dgdb/age-lib.ts", "pkg/dg-daemon/__tests__/dgdb/age-lib*.spec.ts", "pkg/dg-daemon/__tests__/dgdb/age-vectors.spec.ts", "pkg/dg-daemon/__tests__/dgdb/age-interop.spec.ts", "pkg/dg-daemon/__tests__/dgdb/age-stream.spec.ts", "pkg/dg-daemon/__tests__/dgdb/real-age-bin.ts", "pkg/dg-daemon/__tests__/dgdb/pq-line.ts", "scripts/dgdb-fixtures.ts", "pkg/common/fixtures/dgdb/age.json", "pkg/common/__tests__/dgdb-fixtures.spec.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: medium
      qa: [dg:security, dg:qa-perf]
  - id: 3
    name: "native-age-reader"
    depends_on: [2]
    files: ["native/Directory.Packages.props", "native/src/Dg.Daemon/Dg.Daemon.csproj", "native/src/Dg.Core/Credentials/Bech32.cs", "native/src/Dg.Phone/Crypto/Nip19.cs", "native/src/Dg.Daemon/DgDb/**", "native/src/Dg.Daemon/Store/StoreSeams.cs", "native/src/Dg.Daemon/Store/CredentialsDbLive.cs", "native/tests/Dg.Core.Tests/Credentials/**", "native/tests/Dg.Daemon.Tests/DgDb/**", "native/tests/Dg.Daemon.Tests/Credentials/CredentialsDgDbTests.cs", "native/tests/Dg.Daemon.Tests/Rig/CredentialsRig.cs", "native/tests/Dg.Daemon.Tests/Serve/DgDbServeTests.cs", "native/tests/Dg.Parity.Tests/Daemon/DgDbRealAgeTests.cs", "native/tests/Dg.Parity.Tests/Daemon/NativeLiveCredentialsTests.cs"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: high
      effort: xhigh
      qa: [dg:security, dg:qa-perf]
  - id: 4
    name: "bun-age-ops-rewire"
    depends_on: [2, 3]
    files: ["pkg/dg-daemon/src/dgdb/age.ts", "pkg/dg-daemon/src/dgdb/dek.ts", "pkg/dg-daemon/src/dgdb/backup.ts", "pkg/dg-daemon/src/dgdb/index.ts", "pkg/dg-daemon/src/dgdb/migrate/cred.ts", "pkg/dg-daemon/src/store/credentials-store.ts", "pkg/skills-cli/src/backup/**", "pkg/launcher/src/dispatch.ts", "pkg/launcher/__tests__/**", "pkg/dg-daemon/__tests__/dgdb/**", "pkg/dg-daemon/__tests__/prestart-migrate.spec.ts", "pkg/dg-daemon/__tests__/store/credentials-store-backends.spec.ts", "pkg/skills-cli/__tests__/backup*.spec.ts", "pkg/skills-test/__tests__/age-pin.spec.ts", "scripts/dgdb-fixtures.ts", "scripts/dgdb-parity-home.ts", "pkg/common/fixtures/dgdb/identity.json", "native/tests/Dg.Parity.Tests/Daemon/NativeCredentialMigrationTests.cs"]
    agents:
      primary: dg:js
      confidence: high
      complexity: high
      qa: [dg:qa-code, dg:security]
  - id: 5
    name: "six-platform-proof-and-ram"
    depends_on: [3, 4]
    files: ["native/tests/Dg.Daemon.Tests/DgDb/TypageHomeTests.cs", "native/tests/Dg.Daemon.Tests/DgDb/RealAge.cs", "native/tests/Dg.Daemon.Tests/Credentials/CredentialsInteropTests.cs", "native/tests/Dg.Parity.Tests/Daemon/NativeLiveCredentialsTests.cs", "native/tests/Dg.Parity.Tests/Daemon/NativeCredentialMigrationTests.cs", "native/tests/Dg.Parity.Tests/Daemon/RealAge.cs", "pkg/dg-daemon/__tests__/native/credentials-store-interop.spec.ts", "scripts/dgdb-parity-home.ts", "scripts/ram-budget.ts", "scripts/ram-budget/__tests__/**", "scripts/ram-budgets.json", "native/budgets/native-daemon-ram-linux-x64.json", ".github/workflows/native.yml"]
    agents:
      primary: dg:csharp
      confidence: high
      complexity: medium
      qa: [dg:qa-devops, dg:qa-perf]
  - id: 6
    name: "release-live-smoke"
    depends_on: [3, 4]
    files: ["scripts/native-daemon-smoke.ts", "pkg/skills-test/__tests__/native-daemon-smoke*.spec.ts", "pkg/skills-test/__tests__/release-workflow.spec.ts", ".github/workflows/release.yml"]
    agents:
      primary: dg:devops
      confidence: high
      complexity: medium
      qa: [dg:qa-devops, dg:security]
  - id: 7
    name: "runbook-and-notices"
    depends_on: [3, 4]
    files: ["docs/runbooks/dg-db.md", "docs/config.md", "pkg/skills-test/__tests__/config-docs.spec.ts", "THIRD_PARTY_NOTICES.md", "pkg/skills-cli/src/commands/notices.ts", "pkg/skills-cli/src/notices/**", "pkg/skills-cli/src/register-all.ts", "pkg/skills-cli/src/completion/tree.json", "pkg/skills-cli/__tests__/notices.spec.ts"]
    agents:
      primary: dg:js
      confidence: high
      complexity: low
      qa: [dg:qa-code]
  - id: 8
    name: "gate-default-on"
    depends_on: [1, 5, 6, 7]
    files: ["pkg/dg-daemon/src/dgdb/identity.ts", "pkg/dg-daemon/__tests__/dgdb/identity.spec.ts", "native/src/Dg.Daemon/DgDb/AgeIdentityReader.cs", "native/tests/Dg.Daemon.Tests/DgDb/AgeIdentityReaderTests.cs", "native/tests/Dg.Parity.Tests/Daemon/DgDbIdentityParityTests.cs", "pkg/common/src/node/dg-toml.ts", "pkg/common/__tests__/dg-toml.spec.ts", "pkg/common/__tests__/layout.spec.ts", "native/src/Dg.Core/Config/DgTomlValidator.cs", "native/src/Dg.Core/Config/ConfigRules.cs", "native/src/Dg.Daemon/Gate/DbMigrateGate.cs", "native/tests/Dg.Core.Tests/Config/**", "native/tests/Dg.Config.Tests/**", "native/tests/Dg.Daemon.Tests/Gate/**", "pkg/dg-daemon/__tests__/prestart-migrate.spec.ts", "pkg/dg-daemon/__tests__/utils/daemon-harness.ts", "native/tests/Dg.Parity.Tests/Daemon/NativeHome.cs", "scripts/ram-budget.ts", "scripts/native-daemon-smoke.ts", "scripts/native-daemon-parity.ts", "pkg/skills-cli/__tests__/backup-doctor.spec.ts", "pkg/skills-test/__tests__/config-docs.spec.ts", "docs/config.md", "docs/runbooks/dg-db.md", "docs/runbooks/native-daemon.md", "docs/adr/0073-*.md", ".agents/decisions/0073-*.md", ".agents/decisions/0071-*.md"]
    agents:
      primary: dg:js
      confidence: high
      complexity: medium
      qa: [dg:csharp, dg:security, dg:dba]
current_slice: 5
---

# Native age: linked libraries in place of the age program

## Human answers and settled points

- 2026-12-20, human: typage for the Bun side, BouncyCastle for C#, and the gate default goes on as the last slice of this PR (slice 8).
- 2026-12-20, human: the agent Jeepers takes work from this session. Nobody merges but the main loop, after the human answers the merge gate.
- RATIFY 3 is measured (linux-x64, file streams, one run each): JIT off 1.7 to 2.3 MiB/s, JIT on 44 to 98 MiB/s; peak RSS 40 MB at 4 and 32 MiB with the JIT off, 69 and 73 MB with it on. A 256 MiB store needs about 2 minutes with the JIT off, so option (b) applies: `backup` keeps the JIT. Slice 4 also owns `pkg/launcher/src/dispatch.ts` and its spec.
- RATIFY 2 and 6 take the recommended answer (the five texts as written; no credential value in the release smoke).
- 2026-12-20, human: the plan is approved, with its token cost.
- 2026-12-20, human, RATIFY 1: (a) yes. `DG_KEY_SOURCE=file` also keeps a new age identity out of the OS keychain. It lands in slice 8.
- 2026-12-20, human, RATIFY 5: (c). The notices are in `THIRD_PARTY_NOTICES.md`, and a `dg` command prints them. It lands in slice 7. No release asset.
- RATIFY 4 is asked only if the first step of slice 3 fails a budget.
- RATIFY 8 to 16 of bundle 033 belong to its PRs C to F. None of them gates this bundle.

## Context

- Today both runtimes run `age` as a child process: `spawnAge` in `pkg/dg-daemon/src/dgdb/age.ts:26` and `AgeRunner` in `native/src/Dg.Daemon/DgDb/AgeRunner.cs`. C# has the read side only.
- PR B replaces the child process with linked libraries. The file format stays `mlkem768x25519`. Bun uses typage (`age-encryption` 0.3.1) for all six operations. C# uses BouncyCastle.Cryptography 2.7.0 to open the data key only.
- This changes row B of `.agents/spec/033_single_dg_db/plan.md:444`: no installer ships age.
- Bundle: `.agents/spec/035_native_age/`. Integration branch: `feature/native_age`. New ADR: 0073 (0072 is the last record; PR #316 adds no ADR).
- Order of work: ADR and contract first, then the C# reader (the slice that can disprove the plan on size and RAM), then the Bun rewire, then the proofs, then the flip as a removable last slice.

## Decisions taken from the code (not open)

1. **Two seams, not one.** TypeScript gets an operations type with six operations. C# gets one operation (unwrap), because C# never makes, wraps or backs up (decision 0071).
2. **C# reader scope.** It opens a data key only: one STREAM chunk, never a backup file.
3. **Bech32 moves to Dg.Core.** `Nip19.cs:37-65` is fixed to a 32-byte payload, which is the size of the post-quantum identity seed (typage `recipients.js:118`). `Dg.Daemon` cannot reference `Dg.Phone` (decision 0058), so the shared code lives in `Dg.Core`. The new decoder takes a span; `Nip19.cs:40` makes a lowercase string copy of a secret today.
4. **BCL only where there is no `IsSupported` member.** The plan uses the BCL for HKDF and HMAC-SHA256 only, and slice 3 confirms against the net11 SDK that those two types have no `IsSupported` member (I state this from recall). ML-KEM-768, X25519, SHAKE256, SHA3-256 and ChaCha20-Poly1305 come from BouncyCastle on every platform. There is one code path and no runtime fallback.
5. **Static vectors.** typage output is random, so `scripts/dgdb-fixtures.ts --check` verifies the committed vectors by decrypting them. It does not write them again.
6. **Text parity goes through the fixture.** Each runtime asserts the texts of `age.json`. No test compares a native line with a Bun line until both sides are merged (slice 5 restores that).
7. **`DG_AGE_DIR` and `DG_REQUIRE_AGE` stay as test-only names.** `native.yml:83-84`, `dg-daemon-blt.yml:72-73` and `age-pin.spec.ts:109-110` need a locator for the pinned real age. No file under `pkg/*/src`, `native/src` or `docs` reads them after slice 4. `DG_AGE_IDENTITY` stays a product variable.
8. **One leaf imports typage.** Only `pkg/dg-daemon/src/dgdb/age-lib.ts` imports `age-encryption`, and callers reach it with `await import()` (performance learning of 2026-11-23).
9. **Merge order 2, 3, 4.** C# tests read `identity.json` keys that slice 4 removes (`AgeRunnerTests.cs`, `DekUnwrapTests.cs`, `CredentialsDgDbTests.cs:310`). Slice 3 deletes those readers first.
10. **New packages.** The lockfile gets `age-encryption` 0.3.1 and one transitive package, `@noble/post-quantum` 0.5.4 (MIT). The other four typage dependencies are in `bun.lock` at the same versions. BouncyCastle 2.7.0 has no NuGet dependency for `net6.0` and later.
11. **Use `generateHybridIdentity`.** typage `generateIdentity()` makes a classic X25519 key (`recipients.js:24-26`), which dg refuses.
12. **The 4,096-byte cap stays on the plaintext.** That is where the code has it today (`AgeRunner.cs:15`, `DekUnwrap.cs:71-72`). The wrapped input gets no new cap. See contradiction 1 if you meant the input.
13. **The release smoke proves a key open, not a value read.** Both daemons open the credential store at start (`pkg/dg-daemon/src/server/bootstrap.ts:162`, `native/src/Dg.Daemon/Serve/DaemonServe.cs:131`), so a healthy daemon on a live home proves an unwrap in that runtime. No `dg credentials get` exists (`pkg/skills-cli/src/credentials/cli.ts:116`), and `credentials set` needs a registered session (`pkg/common/src/node/credentials-client.ts:121`). See RATIFY 6.

## Claims in the brief that the code contradicts or limits

1. **"Keep the 4 KiB cap."** The cap is on the stdout of age, which is the plaintext: `AgeRunner.cs:15` and `:48`, mapped to the wrong-length text in `DekUnwrap.cs:71-72`. The wrapped input has no cap in either runtime (`age.ts:131-140`). One `mlkem768x25519` stanza is about 1,558 bytes (a 1,120-byte share is 1,494 base64 characters). A key wrapped to 1, 2 and 3 recipients is about 1.7, 3.3 and 4.8 KiB. A 4 KiB cap on the input refuses a third recipient. The plan keeps the cap on the plaintext (decision 12). If you meant a cap on the input, tell me the largest number of recipients to allow; the change is one checkbox of slice 3 and one vector of slice 2.
2. **"Check if any current case covers it."** No RAM case uses a live home. `scripts/ram-budget.ts:459-464` runs `daemon idle` and `daemon with 15 jobs` on a default home. The live-home numbers of 033 slice 9 were measured by hand (`plan.md:489`).
3. **Release smoke.** `smoke-bundle` checks out only `.github/actions` and `scripts` (`release.yml:315-320`) and installs no packages, so the smoke cannot import `pkg/**` or typage. `native-daemon-smoke.ts:18` and `:64-67` remove every `DG_` variable, so the workflow cannot set the gate. Each call makes a new home (`:232`). A Bun-routed start never runs the one-shot (`docs/runbooks/dg-db.md:30`). The packaged `dg` must make the live home, the script must set the gate, and both runtimes must run on one home.
4. **"The installers ship no age binary."** No installer file names age today (no hit in `bootstrap.sh`, `bootstrap.ps1` or `pkg/skills-cli/src/install`). Nothing leaves the installers. The texts that promise it are ADR 0071 lines 11, 143 and 226 and 033 `plan.md:444`.
5. **`DG_AGE_DIR` removal.** It cannot leave the tests and the workflows while CI keeps the real-age anchor. See decision 7.
6. **The fenced runs are not fenced for the age identity.** `scripts/ram-budget.ts` (`fencedEnv`) and `native-daemon-smoke.ts:83` set `DG_KEY_SOURCE=file` to keep the key out of the OS keychain. The age identity store ignores that variable (`identity.ts:68-74`, `AgeIdentityReader.cs:70-82`). A live-home run with no `DG_AGE_IDENTITY` can write the identity to the real keychain. See RATIFY 1.
7. **`scripts/lean-budgets.json`.** It also holds `patchBytes` (1,756,000) against the previous release (`compiled-dg.yml:79`). The typage chunk adds to the patch, not only to the raw and zstd size.
8. **"Proves the cred_live path" in the release smoke.** The smoke cannot read a credential value with the commands that exist. See decision 13 and RATIFY 6.

Confirmed as written: the two runtimes pass the first stderr line of age to the user (`age.ts:66`, `DekUnwrap.cs:74`, `NativeLiveCredentialsTests.cs` cause `wrong-identity`); the spike stops at the first stanza that fails (`AgeSpike.cs.txt:21-28`) and skips the bech32 checksum (`:97`).

## Slice table

| id | name | goal | files (owned) | depends on | primary | QA | complexity |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `adr-linked-age` | ADR 0073 and its decision file, before code lands | `docs/adr/0073-*.md`, `docs/adr/0071-*.md` (link lines), `docs/adr/toc.md`, `.agents/decisions/0073-*.md`, `.agents/decisions/0071-*.md`, `.agents/decisions/README.md`, `.agents/spec/033_single_dg_db/plan.md` (one note) | none | dg:lore | dg:security | low |
| 2 | `age-ops-contract` | typage operations in one leaf, dg-owned texts, known-answer vectors, real-age anchor for Bun | `pkg/dg-daemon/package.json`, `bun.lock`, `pkg/dg-daemon/src/dgdb/age.ts` (additions only), `pkg/dg-daemon/src/dgdb/age-lib.ts`, `pkg/dg-daemon/__tests__/dgdb/age-lib*.spec.ts`, `age-vectors.spec.ts`, `age-interop.spec.ts`, `age-stream.spec.ts`, `real-age-bin.ts`, `pq-line.ts`, `scripts/dgdb-fixtures.ts`, `pkg/common/fixtures/dgdb/age.json`, `pkg/common/__tests__/dgdb-fixtures.spec.ts` | none | dg:js | dg:security, dg:qa-perf | medium |
| 3 | `native-age-reader` | C# opens the data key in process; size and RAM proven | `native/Directory.Packages.props`, `native/src/Dg.Daemon/Dg.Daemon.csproj`, `native/src/Dg.Core/Credentials/Bech32.cs`, `native/src/Dg.Phone/Crypto/Nip19.cs`, `native/src/Dg.Daemon/DgDb/**`, `native/src/Dg.Daemon/Store/StoreSeams.cs`, `native/src/Dg.Daemon/Store/CredentialsDbLive.cs`, `native/tests/Dg.Core.Tests/Credentials/**`, `native/tests/Dg.Daemon.Tests/DgDb/**`, `native/tests/Dg.Daemon.Tests/Credentials/CredentialsDgDbTests.cs`, `native/tests/Dg.Daemon.Tests/Rig/CredentialsRig.cs`, `native/tests/Dg.Daemon.Tests/Serve/DgDbServeTests.cs`, `native/tests/Dg.Parity.Tests/Daemon/DgDbRealAgeTests.cs`, `native/tests/Dg.Parity.Tests/Daemon/NativeLiveCredentialsTests.cs` | 2 | dg:csharp (xhigh) | dg:security, dg:qa-perf | high |
| 4 | `bun-age-ops-rewire` | every Bun caller uses the operations; the runner and its checks are removed | `pkg/dg-daemon/src/dgdb/{age,dek,backup,index}.ts`, `pkg/dg-daemon/src/dgdb/migrate/cred.ts`, `pkg/dg-daemon/src/store/credentials-store.ts`, `pkg/skills-cli/src/backup/**`, `pkg/dg-daemon/__tests__/dgdb/**` (not the slice 2 files), `pkg/dg-daemon/__tests__/prestart-migrate.spec.ts`, `pkg/dg-daemon/__tests__/store/credentials-store-backends.spec.ts`, `pkg/skills-cli/__tests__/backup*.spec.ts`, `pkg/skills-test/__tests__/age-pin.spec.ts`, `scripts/dgdb-fixtures.ts`, `scripts/dgdb-parity-home.ts`, `pkg/common/fixtures/dgdb/identity.json`, `native/tests/Dg.Parity.Tests/Daemon/NativeCredentialMigrationTests.cs` (delete one test) | 2, 3 | dg:js | dg:qa-code, dg:security | high (wide) |
| 5 | `six-platform-proof-and-ram` | typage writes and C# reads on 6 platforms with no skip; a gated live-home RAM case | `native/tests/Dg.Daemon.Tests/DgDb/TypageHomeTests.cs`, `native/tests/Dg.Daemon.Tests/DgDb/RealAge.cs`, `native/tests/Dg.Daemon.Tests/Credentials/CredentialsInteropTests.cs`, `native/tests/Dg.Parity.Tests/Daemon/{NativeLiveCredentialsTests,NativeCredentialMigrationTests,RealAge}.cs`, `pkg/dg-daemon/__tests__/native/credentials-store-interop.spec.ts`, `scripts/dgdb-parity-home.ts`, `scripts/ram-budget.ts`, `scripts/ram-budget/__tests__/**`, `scripts/ram-budgets.json`, `native/budgets/native-daemon-ram-linux-x64.json`, `.github/workflows/native.yml` | 3, 4 | dg:csharp | dg:qa-devops, dg:qa-perf | medium |
| 6 | `release-live-smoke` | `release.yml` proves the live path on 6 platforms in both runtimes | `scripts/native-daemon-smoke.ts`, `pkg/skills-test/__tests__/native-daemon-smoke*.spec.ts`, `.github/workflows/release.yml` | 3, 4 | dg:devops | dg:qa-devops, dg:security | medium |
| 7 | `runbook-and-notices` | runbook, config doc and license notices say what the code does | `docs/runbooks/dg-db.md`, `docs/config.md`, `pkg/skills-test/__tests__/config-docs.spec.ts`, `THIRD_PARTY_NOTICES.md` | 3, 4 | dg:lore | dg:qa-code | low |
| 8 | `gate-default-on` | `[db] migrate` defaults to on (removable) | see slice 8 | 1, 5, 6, 7 | dg:js | dg:csharp, dg:security, dg:dba | medium |

Slices 1 and 2 run in parallel. The first step of slice 3 (a size and RAM measurement with the spike) needs only the real age, so it starts with slice 2 and can stop the plan early. Slices 3 and 4 are built in parallel on disjoint files, but 4 merges after 3: the `depends_on` of slice 4 on slice 3 is merge order, and `dg spec ready` shows slice 4 as blocked until slice 3 is committed. Slices 5, 6 and 7 run in parallel.

## Workers

| Slice | Worker | Why |
| --- | --- | --- |
| 1, 2 | this session | Slice 2 holds the uncommitted pin and gates both workers. It must be on `feature/native_age` before Jeepers starts. |
| 3 | this session | The spike (`/home/detailedghost/.local/state/ai/adhoc/age-native/AgeSpike.cs.txt`) and the local size and RAM measurements are not in git. |
| 4 | **Jeepers, alone** | `pkg/**` and `scripts/dgdb-*.ts` only, plus one deleted C# test. Every test uses a temp `DG_HOME`, `keychain: null` or a fake store. He needs no age binary: `age-interop.spec.ts` skips without `DG_REQUIRE_AGE=1` and CI runs it. He starts from the slice 2 merge and rebases onto slice 3 before his merge. |
| 7 | **Jeepers, alone** | Docs only. No overlap with slices 5 and 6. |
| 5, 6, 8 | this session | Slice 6 needs a release dry run (`workflow_dispatch`, `dry_run: true`). Slice 8 changes harnesses in both runtimes and must not touch a real home. |

Before Jeepers starts, two things must be pushed on `feature/native_age`: the bundle `.agents/spec/035_native_age/plan.md` and the merge of slice 2. Before his slice 4 merges, slice 3 must be merged and he must rebase onto it. He shares no file with this session, so every input he needs is in git or in this plan.

Jeepers could also build slice 3 from the technical notes below, with CI for the numbers. I do not recommend it: it is the slice that can disprove the plan. No slice given to Jeepers reads a real credential, a keychain or the owner's home.

If his branches come in as pull requests into `feature/native_age`, the batch rule applies: one approval for the set before any is opened.

---

## Slice 1 — adr-linked-age

Write the decision before the code, as 033 did for ADR 0071. Agents that work on slices 3 and 4 read `.agents/decisions/0071-*.md`, and three of its rules are wrong after this PR.

#### Engineering
- [x] Run `/dg:adr` to write `docs/adr/0073-<kebab-title>.md` with the title `dg links age libraries and runs no age program`, Topic `Security`, status `Accepted`
- [x] ADR 0073 says that it replaces three parts of ADR 0071 and leaves the rest: (a) the contract "age is a child process ... no library is linked" (0071 line 103), (b) the supply of age (lines 11, 46, 143, 226: a pinned age in the installers, age 1.4.0 or later on the host), (c) key reads (lines 43, 82, 144: `age -d` with the identity on stdin, the `age` binary for backups, "each daemon start needs age")
- [x] ADR 0073 records the decided items: the `mlkem768x25519` format stays; C# links BouncyCastle.Cryptography 2.7.0 and only opens the data key; Bun uses `age-encryption` 0.3.1 at an exact pin; no installer ships age; CI keeps the pinned real age on linux-x64 for interop tests; key making, wrap, backup and migration stay in TypeScript
- [x] ADR 0073 records the measured numbers of the brief (the linux-x64 size cost, the budgets) and names the other platforms as not measured
- [x] ADR 0073 says that the gate default stays off in this record
- [x] Add one link line to ADR 0071 under its status block that names ADR 0073 and the three parts; change no other line of ADR 0071
- [x] Write `.agents/decisions/0073-*.md` with `covers` for `pkg/dg-daemon/src/dgdb/age*.ts`, `native/src/Dg.Daemon/DgDb/Age*.cs`, `native/src/Dg.Core/Credentials/Bech32.cs` and `scripts/pin-age.ts`
- [x] Decision 0073 rules: only `age-lib.ts` imports `age-encryption`, by `await import()`; no dg code starts an `age` program outside tests; C# opens a data key only; BCL crypto in the reader is `HKDF`, `HMACSHA256` and `CryptographicOperations` only; no library error text reaches a user; error texts live in `pkg/common/fixtures/dgdb/age.json`
- [x] In `.agents/decisions/0071-*.md` replace the three rules that name the age program ("Require age 1.4.0 or later ... stdin", "wrapped by `age`", "through `VACUUM INTO` and the `age` binary") with a link to decision 0073
- [x] Regenerate `.agents/decisions/README.md` and the list in `docs/adr/toc.md` with `dg-skills adr index`
- [x] Add one line to the Agent Notes of `.agents/spec/033_single_dg_db/plan.md`: row B is bundle `035_native_age`, and no installer ships age

#### Testing Criteria
##### Contracts
- [x] `dg adr lint --changed --base origin/master` exits 0
- [x] `dg adr relevant pkg/dg-daemon/src/dgdb/age-lib.ts --json` lists 0071 and 0073
- [x] `git diff origin/master -- docs/adr/0071-*.md` shows added lines only

#### Acceptance Criteria
- [x] Given an agent that edits `native/src/Dg.Daemon/DgDb/**`, when it reads its decisions, then no rule tells it to run `age`

## Slice 2 — age-ops-contract

Add the typage operations beside the old runner and rewire nothing. This slice fixes the contract that slices 3 and 4 build to: the operations type, the dg-owned texts and the vectors. It also proves streaming and the real-age anchor for Bun.

#### Engineering
- [x] Write the tests of this slice first and see them fail
- [x] Commit the pin that is in the work tree: `"age-encryption": "0.3.1"` in `pkg/dg-daemon/package.json`, with `bun.lock`
- [x] Add `@scure/base` 2.0.0 to the `devDependencies` of `pkg/dg-daemon` (the version already in `bun.lock`), for the test helper only
- [x] `age.ts` exports the operations type:

```ts
export type AgeOps = {
	generateIdentity(): Promise<{ identity: string; recipient: string }>;
	recipientOf(identity: string): Promise<string>;
	wrap(data: Uint8Array, recipients: readonly string[]): Promise<Uint8Array>;
	unwrap(data: Uint8Array, identity: string): Promise<Uint8Array>;
	encryptFile(inPath: string, outPath: string, recipients: readonly string[]): Promise<void>;
	decryptFile(inPath: string, outPath: string, identity: string): Promise<void>;
};
```

- [x] `age.ts` exports `AGE_TEXT`, the dg-owned texts of the table below
- [x] `age.ts` exports `ageOps: AgeOps`; each method loads `./age-lib` with `await import()` and calls the function of the same name
- [x] `age-lib.ts` is the only file that imports `age-encryption`; it implements the six operations
- [x] `generateIdentity` uses `generateHybridIdentity` and `identityToRecipient`; it throws `AGE_TEXT.cannotMake` unless `isPqIdentity` and `isPqRecipient` both pass
- [x] `wrap` and `encryptFile` refuse an empty recipient list with the existing text `no age recipient; run the install step first`
- [x] `wrap` and `encryptFile` refuse a recipient that fails `isPqRecipient` or the typage decode with `AGE_TEXT.badRecipient`
- [x] `encryptFile` and `decryptFile` pipe a file read stream through the typage stream overload into a file write stream; no call reads a whole file into memory
- [x] `encryptFile` and `decryptFile` create `outPath` with the flag `wx` and mode 0600
- [x] `encryptFile` and `decryptFile` remove `outPath` when the operation fails
- [x] Error mapping in `age-lib.ts`: the typage message `no identity matched any of the file's recipients` gives `AGE_TEXT.noMatch`; an identity that typage refuses gives `AGE_TEXT.badIdentity`; an error with a Node `code` (file I/O) gives `age encrypt failed: <describeError>` or `age decrypt failed: <describeError>`; every other error of a decrypt gives `AGE_TEXT.invalid`
- [x] `real-age-bin.ts` (test only): finds `age` and `age-keygen` in `DG_AGE_DIR`, else on PATH; runs them; with `DG_REQUIRE_AGE=1` a missing age 1.4.0 fails with a line that holds `1.4.0`
- [x] `pq-line.ts` (test only): builds an identity line from a seed with bech32 (`age-secret-key-pq-`, upper case)
- [x] `scripts/dgdb-fixtures.ts` handles `age.json`: with `--renew-age` it writes the vectors again (it needs the real age through `real-age-bin.ts`); in every other run it verifies the committed file and emits it unchanged
- [x] `age.json` holds `texts`, `testOnlySeeds` (hex, marked test-only), `testOnlyKeyHex` (32 bytes) and `vectors`
- [x] Each vector has `name`, `writer`, `seed`, `fileHex` and one of `plainHex` or `error`; a vector may add `dekError`, the text key that the data-key reader gives for a plaintext that opens
- [x] `age.json` holds no text that starts with `AGE-SECRET-KEY-`

Texts (`age.json` key `texts`; the first three are used by both runtimes):

| Key | Text | When |
| --- | --- | --- |
| `invalid` | `age decrypt failed: the age data is not valid` | the header does not parse, a `mlkem768x25519` stanza has a wrong shape, the header HMAC fails, the payload fails or is cut short |
| `noMatch` | `age decrypt failed: the age identity does not match any recipient` | the header is valid and no stanza opens |
| `badIdentity` | `age decrypt failed: the age identity is not valid` | the identity fails the bech32 checksum, prefix or length |
| `badRecipient` | `age encrypt failed: a recipient is not valid` | Bun only |
| `cannotMake` | `could not make a post-quantum age identity` | Bun only |

The texts `the wrapped data key has the wrong length`, `no age identity; run the install step first` and `dg.db holds no wrapped data key; run the install step first` stay as they are in `identity.json`.

Vectors:

| Name | Writer | Content | Result |
| --- | --- | --- | --- |
| `age-one` | age 1.4.0 | the test key to recipient A | opens with A |
| `age-second` | age 1.4.0 | recipients B then A | opens with A |
| `typage-one` | typage 0.3.1 | recipient A | opens with A |
| `typage-second` | typage 0.3.1 | recipients B then A | opens with A |
| `unknown-first` | typage | a stanza of type `dg-test-unknown` with a 10-byte body, then A | opens with A |
| `unknown-long-body` | typage | a `dg-test-unknown` stanza with a 100-byte body, then A | opens with A |
| `unknown-48-body` | typage | a `dg-test-unknown` stanza with a 48-byte body (a full line and an empty line), then A | opens with A |
| `no-match` | typage | recipient B | `noMatch` with A |
| `no-match-two` | typage | recipients B and C | `noMatch` with A |
| `bad-pq-stanza` | typage | a `mlkem768x25519` stanza with a 10-byte share, then A | `invalid` |
| `bad-pq-after-match` | typage | A, then a `mlkem768x25519` stanza with a 10-byte share | opens with A (no reader looks past the stanza that opens) |
| `first-stanza-changed` | from `typage-second` | one body byte of the B stanza changed | `invalid` (header HMAC) |
| `mac-changed` | from `typage-one` | one byte of the MAC line changed | `invalid` |
| `payload-changed` | from `typage-one` | the last byte changed | `invalid` |
| `payload-cut` | from `typage-one` | the last byte removed | `invalid` |
| `bad-version` | from `typage-one` | first line `age-encryption.org/v2` | `invalid` |
| `not-age` | none | 64 zero bytes | `invalid` |
| `empty` | none | 0 bytes | `invalid` |
| `plain-31`, `plain-33` | typage | a 31-byte and a 33-byte plaintext to A | opens; `dekError` is `wrongLength` |
| `plain-4097` | typage | a 4,097-byte plaintext to A | opens; `dekError` is `wrongLength` |
| `bad-checksum` | from `typage-one` | the identity line of A with its last character changed (built by the test) | `badIdentity` |
| `bad-checksum-not-age` | from `not-age` | the same changed identity line with data that is not an age file | `badIdentity` (the identity is checked first) |

The unknown and bad stanzas come from a custom typage `Recipient` whose `wrapFileKey` returns a `Stanza`, so the header HMAC is valid.

#### Testing Criteria
##### Contracts
- [x] `ageOps.generateIdentity()` returns an identity that passes `isPqIdentity` and a recipient that passes `isPqRecipient`; `recipientOf(identity)` returns the same recipient
- [x] `unwrap(wrap(data, [r]), identity)` returns `data` for 0, 32, 65,536 and 65,537 bytes
- [x] `decryptFile(encryptFile(...))` gives a file with the same SHA-256 for 0, 65,536, 65,537 and 3,000,000 bytes
- [x] Each vector of `age.json` gives its `plainHex` or the text of its `error` key through `ageOps.unwrap`
- [x] `scripts/dgdb-fixtures.ts --check` exits 1 when one byte of a vector changes
- [x] `scripts/dgdb-fixtures.ts --check` exits 1 when a text of `AGE_TEXT` differs from `age.json`
- [x] A spec reads every file under `pkg/*/src`: exactly one file has `from "age-encryption"`, and no file has a static import of `./age-lib`
##### Real age (linux-x64 anchor, `age-interop.spec.ts`)
- [x] `age-keygen -y` of a typage identity equals `recipientOf`
- [x] typage opens a file that real age wrote, for 0, 32, 65,536 and 65,537 bytes, by bytes and by file
- [x] Real age opens a file that typage wrote, for the same sizes, by bytes and by file
- [x] With two recipients each identity opens the file, in both directions
- [x] A wrong identity and a changed byte are refused in both directions
- [x] With `DG_REQUIRE_AGE=1` and no age, the spec fails with a line that holds `1.4.0`; unset, it skips
##### Edge cases
- [x] `encryptFile` to an `outPath` that exists fails and leaves the file as it was
- [x] `decryptFile` of `payload-cut` leaves no file at `outPath`
##### Performance
- [x] First measure: a child process with `BUN_JSC_useJIT=0` encrypts and then decrypts a 4 MiB file; the slice summary records MiB per second with the JIT off and on (no speed is measured today; 3,000,000 bytes is the largest size proven)
- [x] If the 4 MiB run with the JIT off is slower than 0.5 MiB per second, stop and report it under RATIFY 3 before the next checkbox
- [x] A child process with `BUN_JSC_useJIT=0` encrypts and then decrypts a 32 MiB file; its peak RSS is under 16 MiB above the same run with a 4 MiB file; the test has a timeout of 180 seconds
##### Security
- [x] No error of the six operations contains a typage, noble or scure message (the spec makes each mapped class throw and compares the whole text)
- [x] `rg -c "AGE-SECRET-KEY-" pkg/common/fixtures` gives no hit

#### Acceptance Criteria
- [x] Given this slice only, when the daemon runs, then no behavior changes (the old runner is still the product path)
- [x] Given the vectors that real age 1.4.0 wrote, when typage opens them on a host with no age, then the test key comes back

## Slice 3 — native-age-reader

Give C# an in-process reader for the wrapped data key and remove `AgeRunner`. This slice can disprove the plan: it must hold the native size budget and the 30 MB daemon peak on a live home. It keeps the real-age anchor: real age writes, C# reads.

#### Engineering
- [x] First step, before any other work and in parallel with slice 2: put the spike code behind `DekUnwrap` on a throwaway branch, publish linux-x64, and measure the binary size, `native-ram-budget.ts`, and `daemon idle` and `daemon with 15 jobs` on a live home that the real age made in a temp folder; record the numbers
- [x] If a live-home peak is over 30 MB or the size is over the budget, stop and report it under RATIFY 4; do not go on
- [x] Write the tests of this slice and see them fail
- [x] Confirm against the net11 SDK that `HKDF` and `HMACSHA256` have no `IsSupported` member, and record it in the slice summary; if one has, use BouncyCastle for it
- [x] `Directory.Packages.props`: `BouncyCastle.Cryptography` 2.7.0; `Dg.Daemon.csproj` references it; no other project does
- [x] `Dg.Core/Credentials/Bech32.cs`: `TryDecode32(ReadOnlySpan<char> hrp, ReadOnlySpan<char> value, Span<byte> output)` and `Encode32(hrp, data)`; it checks the checksum, refuses mixed case, and makes no string copy of `value`
- [x] `Nip19.cs` calls `Bech32`; its public members and its exception text do not change
- [x] `IAgeUnwrapper` replaces `IAgeRunner`: `byte[] Unwrap(ReadOnlySpan<byte> wrapped, Secret identity)`; the caller owns and clears the result
- [x] `AgeFile` parses the header: the version line, each stanza (arguments, body lines of at most 64 characters, a short last line), the `---` MAC line, and the payload offset
- [x] `AgeUnwrapper` reads the stanzas in order: it skips a type that is not `mlkem768x25519`; it refuses a `mlkem768x25519` stanza that has not 2 arguments, a 1,120-byte share and a 32-byte body; it goes to the next stanza when the stanza does not open; it stops at the first stanza that opens
- [x] `AgeUnwrapper` checks the header HMAC with `CryptographicOperations.FixedTimeEquals` before it reads the payload
- [x] `AgeUnwrapper` reads one last STREAM chunk; a plaintext over 4,096 bytes gives the wrong-length text and is not decrypted
- [x] Classification equals typage: header or stanza shape, HMAC and payload failures give `invalid`; a valid header with no stanza that opens gives `noMatch`; an identity that `Bech32.TryDecode32` refuses gives `badIdentity`
- [x] Every failure is an `AgeException` with a text of `age.json`; a BouncyCastle exception is caught and never becomes a message
- [x] The reader clears with `CryptographicOperations.ZeroMemory`: the seed, the 96 expanded bytes, both shared secrets, the combined secret, the HPKE key and nonce, the file key, the HMAC key, the payload key, and the plaintext on a failure path
- [x] The slice summary lists each BouncyCastle object that keeps a key copy that the reader cannot clear
- [x] BCL crypto in the reader files is `HKDF`, `HMACSHA256` and `CryptographicOperations` only
- [x] `DekUnwrap` keeps its public members; it calls `IAgeUnwrapper`, makes no temp folder and writes no file
- [x] `StoreSeams.Age` is an `IAgeUnwrapper?`; `CredentialsDgDb.Unwrap` uses `new AgeUnwrapper()` when it is null
- [x] Delete `AgeRunner.cs`, `IAgeRunner.cs`, `AgeRunnerTests.cs` and the fake programs of `AgeTestKit.cs`; `FakeAgeRunner` becomes a fake `IAgeUnwrapper`
- [x] `DgDbServeTests.cs:35`: remove the fake `age` program and its `DG_AGE_DIR`; the serve tests use a home that opens with `AgeUnwrapper`, or a fake `IAgeUnwrapper`
- [x] `NativeLiveCredentialsTests`: remove the cause `missing-age`; move `wrong-identity` out of the two-runtime theory into a test that compares the native line with `dg daemon: cannot open the dg.db data key: ` plus `texts.noMatch`
- [x] `DgDbRealAgeTests` gets the anchor: the real `age-keygen -pq` makes two identities, the real `age -e -R` wraps 32 bytes, and `AgeUnwrapper` opens the result
- [x] Spec 027 and 032 rules hold: sealed records, `Secret`, no reflection, no `System.Text.RegularExpressions` in `Dg.Daemon`, zero IL and trim warnings

Technical notes (from the spike, which opened a real age 1.4.0 file; the vectors of slice 2 are the authority):
- Identity: bech32 with the prefix `age-secret-key-pq-` and a 32-byte seed. `SHAKE256(seed)` gives 96 bytes: 64 for the ML-KEM-768 seed, 32 for the X25519 secret.
- Share: 1,088 bytes of ML-KEM ciphertext, then 32 bytes of X25519 public key. Combined secret: `SHA3-256(ssMlKem, ssX25519, shareX25519, ownX25519Public, 5c 2e 2f 2f 5e 5c)`.
- HPKE base mode: suite `HPKE` + `64 7a 00 01 00 03`, info `age-encryption.org/mlkem768x25519`, a 32-byte key and a 12-byte nonce, ChaCha20-Poly1305, no AAD. The 32-byte stanza body opens to a 16-byte file key.
- Header key: `HKDF-SHA256(file key, no salt, "header")`; HMAC-SHA256 over the header through `---`.
- Payload: a 16-byte nonce, key `HKDF-SHA256(file key, nonce, "payload")`, chunk nonce of 11 zero bytes and `01`.

#### Testing Criteria
##### Contracts
- [ ] Each vector of `age.json` gives, through `DekUnwrap`, its `plainHex`, or the text of its `error` key, or the text of its `dekError` key when it has one (a test builds the identity line with `Bech32.Encode32`); the test runs on all 6 legs of `native.yml` and has no skip
- [x] `bad-pq-after-match` opens (a reader that checks every stanza first fails this)
- [x] `age-second` and `typage-second` open (the spike fails this)
- [x] `Bech32.TryDecode32` accepts a line in lower case and in upper case, and refuses mixed case, a changed character, a wrong prefix and a wrong length
- [x] `Nip19Tests` pass with no change to the test file
- [x] `DekUnwrap.KeyId` of each opened vector equals the `keyIds` rule of `identity.json`
- [x] Real age, linux-x64: C# opens a key that the real age wrapped to one recipient
- [x] Real age, linux-x64: C# opens a key that the real age wrapped to two recipients, with the matching one second
- [x] A native serve on a live home with a wrong identity prints `dg daemon: cannot open the dg.db data key: age decrypt failed: the age identity does not match any recipient`, exits 1 and leaves `native-starts.json` closed
##### Edge cases
- [x] A header with no `---` line, a body line of 65 characters and a stanza with no argument each give `invalid`
- [x] A 1,000,000-byte input of `-> x` lines returns `invalid` in under 1 second
##### Performance
- [x] The linux-x64 publish is under 15,300,000 bytes raw and 5,830,000 bytes zstd, and `native/budgets/native-linux-x64.json` does not change
- [x] `bun scripts/native-ram-budget.ts --gate` passes on linux-x64 with no change to `native/budgets/native-ram-linux-x64.json`
- [x] `daemon idle` and `daemon with 15 jobs` on a live home each peak under 30 MB; the home comes from `scripts/dgdb-parity-home.ts --live` in a temp folder with `DG_AGE_IDENTITY`; the slice summary records both numbers
- [ ] The slice summary records the raw size of the binary on each of the 6 RIDs from the `native.yml` step summary
##### Security
- [x] `ToString` of each new record shows no key byte and no identity
- [x] No test and no fixture holds a text that starts with `AGE-SECRET-KEY-` followed by a valid body
- [ ] NativeAOT publish with warnings as errors has zero IL and trim warnings on all 6 legs

#### Acceptance Criteria
- [x] Given a home that TypeScript made with the real age, and whose prestart one-shot already ran, when the native daemon serves with no age on `PATH` and `DG_AGE_DIR` unset, then it reads the credentials
- [x] Given this slice, when `rg -n "AgeRunner|ProcessLauncher" native/src/Dg.Daemon/DgDb` runs, then it has no hit

## Slice 4 — bun-age-ops-rewire

Move every Bun caller from the process runner to `AgeOps`, then remove the runner, the version check and the two variables. This is the wide slice: about 25 test files inject the old seam.

#### Engineering
- [x] Write or change the tests first and see them fail
- [x] `dek.ts`: `ensureAgeKey`, `rewrapDek`, `readDek` and `ensureDek` take `ops: AgeOps` in place of `run: AgeRunner`; a wrap passes `readRecipients(recipientsPath(paths))`
- [x] `backup.ts`: `createBackups`, `verifyBackup` and `restoreBackup` take `ops: AgeOps` and call `encryptFile` and `decryptFile`
- [x] `migrate/cred.ts`: remove the `assertAge` step and its skip; `CredentialSeams.age` is an `AgeOps`
- [x] `credentials-store.ts`: `extra.age ?? ageOps`
- [x] `pkg/skills-cli/src/backup/run.ts`: `BackupDeps.run` becomes `ops?: AgeOps` with the default `ageOps`
- [x] `pkg/launcher/src/dispatch.ts`: `backup` keeps the JIT, with a spec for the route and a recorded peak RSS of `backup create` on a 32 MiB store
- [x] `scripts/dgdb-parity-home.ts` and `scripts/dgdb-fixtures.ts` use `ageOps` and fake `AgeOps` objects
- [x] `fake-age.ts` becomes an in-memory `AgeOps` with a `calls` list; `cred-home.ts` `liveSeams` returns an `AgeOps` whose `unwrap` gives the test key
- [x] `credentials-store-backends.spec.ts:195-197` expects `cannot open the dg.db data key: ` plus `texts.noMatch` of `age.json`
- [x] Rename `cred-real-age.spec.ts` to `cred-typage.spec.ts` and `migrate-real-age.spec.ts` to `migrate-typage.spec.ts`; they use `ageOps` and have no skip
- [x] Delete `real-age.spec.ts`; its backup round trip moves to `backup.spec.ts` with `ageOps`; `age-pin.spec.ts` points its gate test at `age-interop.spec.ts`

Removals (each one is a checkbox):
- [x] `MIN_AGE`, `assertAge`, `parseAgeVersion`, `atLeastMin` (`age.ts:7`, `:73-90`) and the `assertAge` call in `dek.ts:27`
- [x] `spawnAge`, `AgeRunner`, `AgeResult`, `AGE_TIMEOUT_MS`, `must` and the six runner functions (`age.ts:11-63`, `:65-68`, `:92-104`, `:118-140`)
- [x] `DG_AGE_DIR` and `DG_AGE_TIMEOUT_MS` reads (`age.ts:27-37`, `:46-47`)
- [x] The skip `age 1.4.0 or later was not found` (`migrate/cred.ts:212-216`) and its tests (`migrate.spec.ts:179-197`, `prestart-migrate.spec.ts:106-112`)
- [x] The doctor age check: `ageBinary`, `AGE_HELP`, the version probe and the warn branch (`doctor.ts:10`, `:13-17`, `:28-34`); the `db-migration` line becomes `db.migrate <on|off>; cred_live <yes|no>; identity <where>` with status `info`
- [x] The runner texts of `identity.json`: `relativeDir`, `missingFile`, `cannotStart`, `timeouts`, `defaultTimeoutSeconds`, `exitFailure`
- [x] The texts `age-keygen -pq failed`, `age-keygen -y failed`, `age encrypt failed: <stderr>`, `age decrypt failed: <stderr>`, `age --version failed`, `age 1.4.0 or later is required`
- [x] The spec cases for those items in `age.spec.ts`, `edges.spec.ts`, `review2.spec.ts:160-170`, `mutation-coverage.spec.ts:60-105` and `:345-348`, `dek.spec.ts:64-66`, `backup-doctor.spec.ts`
- [x] The C# test `Serve_GateOnWithoutAge_PrintsOneSkipLineEachStartAndServesFromCredentialsDb` and the constant `SkipLine` (`NativeCredentialMigrationTests.cs:20`, `:279-300`)

Specs and helpers that inject the old seam (all move to `AgeOps`): in `pkg/dg-daemon/__tests__/dgdb`: `fake-age.ts`, `cred-home.ts`, `migrate-home.ts`, `age.spec.ts`, `dek.spec.ts`, `dek-read.spec.ts`, `edges.spec.ts`, `backup.spec.ts`, `backup-source-paths.spec.ts`, `migrate.spec.ts`, `mutation-coverage.spec.ts`, `review-fixes.spec.ts`, `review2.spec.ts`, `real-age.spec.ts`, `cred-real-age.spec.ts`, `migrate-real-age.spec.ts`; also `__tests__/prestart-migrate.spec.ts`, `__tests__/store/credentials-store-backends.spec.ts`, `__tests__/native/credentials-interop-home.ts`, `__tests__/utils/daemon-harness.ts` (through `dgdb-parity-home.ts`); `pkg/skills-cli/__tests__/backup-command.spec.ts` and `backup-doctor.spec.ts`; `pkg/skills-test/__tests__/age-pin.spec.ts`; `scripts/dgdb-fixtures.ts` and `scripts/dgdb-parity-home.ts`. The C# list is in slice 3.

#### Testing Criteria
##### Contracts
- [x] `ensureAgeKey` on a host with `PATH` empty makes a key, a recipients file and a wrapped data key
- [x] `ensureDek` then `readDek` return the same 32 bytes with `ageOps`
- [x] `rewrapDek` after a second recipient is added gives a key that each identity opens
- [x] `createBackups` then `verifyBackup` with the identity then `restoreBackup` give a database that passes `integrity_check`, with `PATH` empty
- [x] `migrateCredentials` on the legacy fixture home with the gate on and `PATH` empty gives `cred_live` = 1 and `user_version` 1001
- [x] A live home with a wrong identity fails `CredentialStore.open` with `cannot open the dg.db data key: age decrypt failed: the age identity does not match any recipient`
- [x] `bun scripts/dgdb-fixtures.ts --check` passes, and `identity.json` holds none of the six runner keys
- [x] `rg -n "DG_AGE_DIR|DG_AGE_TIMEOUT_MS|spawnAge|assertAge|MIN_AGE|age-keygen" pkg/*/src scripts/dgdb-*.ts` has no hit
##### Edge cases
- [x] A recipients file with zero recipients makes `ensureDek` fail with `no age recipient; run the install step first`
- [x] A backup of a 32 MiB database succeeds inside a test timeout of 180 seconds, and the scratch folder is gone after it
- [x] `readDek` gives `the wrapped data key has the wrong length` for the vectors `plain-31`, `plain-33` and `plain-4097`
- [x] `verifyBackup` with no identity reads the first 22 bytes only and does not load `age-lib`
##### Performance
- [x] `bun scripts/ram-budget.ts --gate` passes with no change to `scripts/ram-budgets.json`
- [x] `bun scripts/lean-size.ts --gate` passes with no change to `scripts/lean-budgets.json`; the slice summary records the raw, zstd and patch change
- [x] `dg --version`, `dg --help` and a daemon start on a home that is not live do not load `age-lib` (the spec of slice 2 on static imports still passes)
##### Security
- [x] No plaintext credential, key or identity is written to a file or a log line by the move (the 033 slice 10 specs pass unchanged)
- [x] The data key buffer is filled with zeros after use in `migrate/cred.ts`, as it is today

#### Acceptance Criteria
- [x] Given a host with no `age` program, when `dg backup init`, `dg backup create` and a gated daemon start run, then each one succeeds
- [x] Given a wrapped key that the real age 1.4.0 wrote (the vector `age-one`, and the CI anchor of slice 2), when `readDek` runs with `ageOps`, then the test key comes back

## Slice 5 — six-platform-proof-and-ram

Prove the pair on every platform with no age binary, and put the live-home RAM under a gate. The linux-x64 real-age anchor stays.

#### Engineering
- [ ] Write the tests first and see them fail
- [ ] `scripts/dgdb-parity-home.ts` gets `--match-second`: the recipients file lists a second, made-on-the-spot recipient before the one of the identity
- [ ] `TypageHomeTests.cs` (`Dg.Daemon.Tests`): runs `bun scripts/dgdb-parity-home.ts` in a temp folder, then reads the identity file and opens the data key in C#; it finds bun with `ExecutableLookup.Which`; a missing bun is a failure; it has no `Assert.Skip` and no OS guard
- [ ] Remove `RealAge.Require()` from the tests that no longer need age: `CredentialsInteropTests` (2 tests), `NativeLiveCredentialsTests`, `NativeCredentialMigrationTests`; their Linux guards stay
- [ ] `RealAge.Require()` stays only in the anchor tests of `DgDbRealAgeTests`
- [ ] Remove each `DG_AGE_DIR` that a test passes to a dg process or a bun script: `NativeLiveCredentialsTests.cs:32` and `:39`, `NativeCredentialMigrationTests.cs:29` and `:210`, `CredentialsInteropTests.cs:71`, `:104` and `:195` (`DgDbServeTests.cs:35` left in slice 3, and `NativeCredentialMigrationTests.cs:287` left in slice 4)
- [ ] `NativeLiveCredentialsTests`: put `wrong-identity` back in the two-runtime theory (both lines now equal `texts.noMatch`)
- [ ] `credentials-store-interop.spec.ts`: the dgdb mode no longer depends on `DG_REQUIRE_AGE`
- [ ] `scripts/ram-budget.ts`: a case `daemon idle on a live home`. Its setup makes an identity file with `age-lib`, sets `DG_AGE_IDENTITY`, runs `<dg> daemon __prestart` with `DG_DB_MIGRATE=1`, and fails unless `core_meta.cred_live` is the integer 1; the measured start has no `DG_DB_MIGRATE`
- [ ] Add the case to `scripts/ram-budgets.json` (measured peak plus 5 %) and to `native/budgets/native-daemon-ram-linux-x64.json` at `peakMB` 30
- [ ] `native.yml`: add the case to the `--only` list of the `native-daemon` job
- [ ] The pinned-age steps of `native.yml` and `dg-daemon-blt.yml` do not change

#### Testing Criteria
##### Contracts
- [ ] `TypageHomeTests` passes on linux-x64, linux-arm64, win-x64, win-arm64, osx-x64 and osx-arm64, with one recipient and with `--match-second`; the run log of each leg shows it as passed, not skipped
- [ ] The `age.json` vector test of slice 3 passes on the same 6 legs
- [ ] `dotnet test` on the 5 legs with no age shows zero tests skipped for the reason `age 1.4.0 or later is not installed`, except the anchor tests
- [ ] On linux-x64 with `DG_REQUIRE_AGE=1` the anchor tests run and pass
- [ ] `rg -l "DG_AGE_DIR" native/tests` lists only `DgDbRealAgeTests.cs` and the two `RealAge.cs` files
- [ ] `daemon idle on a live home` passes `--gate` for the native binary (30 MB) and for the compiled Bun dg
- [ ] The case fails with a clear line when its home is not live
##### Security
- [ ] The RAM case passes `DG_AGE_IDENTITY` to every dg process that it starts, so no process builds a keychain backend (`identity.ts:105-113`, `AgeIdentityReader.cs:53-57`); this holds for each answer to RATIFY 1
- [ ] The identity file of the RAM case is under its temp root and has mode 0600

#### Acceptance Criteria
- [ ] Given a runner with no age, when `native.yml` runs a leg, then typage writes a wrapped key and C# opens it
- [ ] Given a later change that adds 6 MB to the live-home start, when CI runs, then the new case fails

## Slice 6 — release-live-smoke

Make `release.yml` prove the live path from the packaged pair layout, native and Bun on one home, on all 6 platforms. The script sets the gate, so this slice is valid with the default off or on. The script makes its own identity file and passes `DG_AGE_IDENTITY`, so no process builds a keychain backend and the slice waits for no decision.

What it proves: typage makes the key and wraps the data key in the one-shot, the C# reader opens it at native start, and typage opens it at Bun start (decision 13). It writes no credential value (RATIFY 6).

#### Engineering
- [x] Write the spec changes first and see them fail
- [x] `native-daemon-smoke.ts` gets `--live`: one home for the whole run; the script sets `DG_DB_MIGRATE=1` and `DG_AGE_IDENTITY` in the child environment itself, because `smokeEnv` removes every outer `DG_` variable
- [x] The script writes the identity file under its temp root with mode 0600: 32 random bytes as bech32 with the prefix `age-secret-key-pq-`, in upper case, and a line end. The encoder is a private function of the script, because the `smoke-bundle` checkout has no packages
- [x] The script never prints the identity line
- [x] Pass 1, native: start the daemon as the script does today, wait for `/healthz` 200, check that the image is `dg`, stop
- [x] Check after pass 1, read with `bun:sqlite`: `core_meta.cred_live` is the integer 1, `core_meta.dek_wrapped` is a blob, and `PRAGMA user_version` of `credentials.db` is 1001
- [x] Pass 2, Bun: start the same home with `DG_DAEMON_NATIVE=0`, wait for `/healthz` 200, check that the image is `dg-core`, stop
- [x] Pass 3, native again: start the same home, wait for `/healthz` 200, stop
- [x] The smoke fails when a start prints a line that begins `dg daemon: dg.db migration` or `dg daemon: cannot open the dg.db data key`
- [x] `release.yml` `smoke-bundle`: one new step after the two daemon smoke steps runs the script with `--live`; the two steps of today stay (decision 0070)
- [ ] Run the workflow with `dry_run: true` on the branch and link the run in the slice summary

#### Testing Criteria
##### Contracts
- [ ] The dry run shows the live step green on linux-x64, linux-arm64, darwin-x64, darwin-arm64, windows-x64 and windows-arm64
- [x] On each platform the log names both images: `dg` for passes 1 and 3 and `dg-core` for pass 2
- [x] A spec for the script: a home whose `cred_live` is not 1 after pass 1 gives a failure line that names `cred_live`
- [x] A spec for the script: a data-key line on stderr in pass 2 gives a failure line that names the Bun pass
- [x] A spec for the script: the identity line that the private encoder makes passes `isPqIdentity`, and `ageOps.recipientOf` accepts it
##### Security
- [x] The home has no `identity.in-keychain` file and no `identity.dpapi` file after the run
- [x] The log holds no text that starts with `AGE-SECRET-KEY-`

#### Acceptance Criteria
- [ ] Given a release build with a C# reader that cannot open a typage-wrapped key on one platform, when the smoke runs, then that platform fails before anything is published
- [ ] Given a person who runs the script with `--live` on a machine with a real keychain, when it ends, then the keychain has no new item

## Slice 7 — runbook-and-notices

Make the runbook, the config doc and the notices match the code. The texts here assume the gate default is off.

#### Engineering
- [x] `docs/runbooks/dg-db.md`: remove the `DG_AGE_DIR` row (line 38)
- [x] Remove Deploy step 1, "Install age 1.4.0 or later" (line 49), and number the steps again
- [x] Verify step 1 (line 58): remove "the age version"
- [x] Operate (line 65): "Each start needs the identity"; remove `age -d`
- [x] Errors table: remove the row `skipped: age 1.4.0 or later was not found` (line 74)
- [x] Errors table: the data-key row (line 82) names the identity only; add one row for each of `invalid`, `noMatch` and `badIdentity` with a cause and a fix
- [x] FAQ (line 117): the answer names the identity and no age program
- [x] Set `last_verified` to the date of the change
- [x] `docs/config.md:38`: "It needs the age identity"; remove both mentions of age as a program
- [x] `config-docs.spec.ts:48`: remove `age 1.4.0` from the expected texts
- [x] `THIRD_PARTY_NOTICES.md`: a section `Linked libraries` with BouncyCastle.Cryptography 2.7.0 (MIT), age-encryption 0.3.1 (BSD-3-Clause) and @noble/post-quantum 0.5.4 (MIT); each entry has the source URL and the full license text copied from the package (`LICENSE.md` of the NuGet package, `LICENSE` of each npm package)
- [x] `dg notices` prints `THIRD_PARTY_NOTICES.md` to stdout and exits 0. The build embeds the file as a text import behind `await import()`, so there is one source and no second copy. Register it in `register-all.ts` with the lazy pattern of `commands/stash.ts`, and write `completion/tree.json` again with `scripts/completion-trees.ts`
- [x] The C# front door gets no new route: it passes the command to `dg-core`, as it does for each command that it does not own

#### Testing Criteria
##### Contracts
- [x] `rg -n "DG_AGE_DIR|age 1\.4\.0|age -d|Install age" docs/runbooks docs/config.md` has no hit
- [x] `bun test pkg/skills-test/__tests__/config-docs.spec.ts` passes
- [x] `migrate-rollback.spec.ts`, which runs the SQL blocks of the runbook, passes unchanged
- [x] Each text of `age.json` keys `invalid`, `noMatch` and `badIdentity` is in the runbook word for word (a spec compares them)
- [x] The stdout of `dg notices` is equal to `THIRD_PARTY_NOTICES.md` byte for byte, also from a compiled binary that runs outside the repository
- [x] A spec reads the pins in `pkg/dg-daemon/package.json`, `bun.lock` and `native/Directory.Packages.props`, and fails when the version of one of the three libraries differs from its notice
- [x] `scripts/lean-budgets.json` does not change

#### Acceptance Criteria
- [x] Given a person with no age program, when they follow the Deploy steps, then no step asks for one
- [x] Given an installed dg and no repository, when a person runs `dg notices`, then they read the license text of each of the three libraries

## Slice 8 — gate-default-on (removable)

Change the default of `[db] migrate` to on. Slices 1 to 7 set the gate where they need it and say "default off" in their docs, so this slice can be removed, or moved to a later PR, with no change to them.

Files: `pkg/dg-daemon/src/dgdb/identity.ts`, `pkg/dg-daemon/__tests__/dgdb/identity.spec.ts`, `native/src/Dg.Daemon/DgDb/AgeIdentityReader.cs`, `native/tests/Dg.Daemon.Tests/DgDb/AgeIdentityReaderTests.cs`, `native/tests/Dg.Parity.Tests/Daemon/DgDbIdentityParityTests.cs`, `pkg/common/src/node/dg-toml.ts`, `pkg/common/__tests__/dg-toml.spec.ts`, `pkg/common/__tests__/layout.spec.ts`, `native/src/Dg.Core/Config/{DgTomlValidator,ConfigRules}.cs`, `native/src/Dg.Daemon/Gate/DbMigrateGate.cs`, `native/tests/Dg.Core.Tests/Config/**`, `native/tests/Dg.Config.Tests/**`, `native/tests/Dg.Daemon.Tests/Gate/**`, `pkg/dg-daemon/__tests__/prestart-migrate.spec.ts`, `pkg/dg-daemon/__tests__/utils/daemon-harness.ts`, `native/tests/Dg.Parity.Tests/Daemon/NativeHome.cs`, `scripts/ram-budget.ts`, `scripts/native-daemon-smoke.ts`, `scripts/native-daemon-parity.ts`, `pkg/skills-cli/__tests__/backup-doctor.spec.ts`, `pkg/skills-test/__tests__/config-docs.spec.ts`, `docs/config.md`, `docs/runbooks/dg-db.md`, `docs/runbooks/native-daemon.md`, `docs/adr/0073-*.md`, `.agents/decisions/0073-*.md`, `.agents/decisions/0071-*.md`.

#### Engineering
- [ ] Write the default tests first and see them fail
- [ ] TypeScript default: `DG_TOML_DEFAULTS["db.migrate"]` (`dg-toml.ts:45`), the parse default (`:292`) and the env fallback (`:496`) become `true`
- [ ] C# default: `DgTomlValidator.cs:85` and `ConfigRules.cs:15` become `true`; `DbMigrateGate` returns on for an empty config
- [ ] A gate value or a `config.toml` that does not parse keeps its meaning of today: one skip line in TypeScript, off in C#
- [ ] Regenerate the config fixtures (`native/tests/Dg.Core.Tests/Config/fixtures/**`, `native/tests/Dg.Config.Tests/fixtures/cases.json`) with their scripts
- [ ] Every harness that starts a daemon sets `DG_DB_MIGRATE=0` unless the run asks for the move: `daemon-harness.ts` (today it reads `DG_DB_MIGRATE === "1"`), `fencedEnv` in `ram-budget.ts`, `smokeEnv` in `native-daemon-smoke.ts` for the two old passes, `native-daemon-parity.ts`, `NativeHome.cs`
- [ ] List every other daemon starter with `rg -l "daemon.*serve|ensureDaemonRunning" pkg/*/__tests__ scripts native/tests` and pin each one
- [ ] Docs: the default cell of `docs/config.md` is `true`; the runbook says the gate is on by default and how to turn it off before the first start; `native-daemon.md:88` no longer says "opt-in"
- [ ] ADR 0073 gets a section `Gate default` (on, from this change); decision 0073 gets one rule; decision 0071 changes "(default off)" to a link

Key source (RATIFY 1, answer (a)). Make it its own commit, before the default changes, so that a revert of the default keeps it:

- [ ] `identity.ts`: with `DG_KEY_SOURCE=file` and no `identity.in-keychain` mark, `read` and `write` build no keychain backend, and a new identity goes to the 0600 file. `DG_AGE_IDENTITY` still wins
- [ ] `AgeIdentityReader.cs`: the same rule for the read
- [ ] A home with the mark still reads the keychain, so no host loses its identity
- [ ] Windows: an existing `identity.dpapi` file is still read, because it has no mark; only a new identity goes to the 0600 file
- [ ] `docs/runbooks/dg-db.md`: one row for the variable and both keys

#### Testing Criteria
##### Contracts
- [ ] `DG_KEY_SOURCE=file`, no mark: a keychain fake that counts its calls gets none, in both runtimes; `DgDbIdentityParityTests` has one row with the mark and one without it
- [ ] No env and no `config.toml`: `dbMigrateEnabled` is true in TypeScript, and `DbMigrateGate.IsOn` is true in C#
- [ ] `DG_DB_MIGRATE=0` and `db.migrate = false` each give false in both runtimes
- [ ] A fresh home with no gate setting: after the first native start `cred_live` is 1 and the fenced stub exists
- [ ] A legacy fixture home with no gate setting: after the first native start the credentials read from dg.db and `user_version` is 1001
- [ ] A legacy home with `db.migrate = false`: no dg.db and no migration line
- [ ] A start with `DG_DAEMON_NATIVE=0` on a home that is not live serves from `credentials.db` and prints no line
- [ ] The full suites of both runtimes pass with no `DG_DB_MIGRATE` in the outer environment
- [ ] `scripts/native-daemon-parity.ts` passes with the gate pinned off and with `DG_DB_MIGRATE=1`
##### Security
- [ ] With `DG_HOME` unset in a spec process, no spec of the suite starts a daemon (a spec asserts that each harness sets `DG_HOME` to a temp folder before a start)
- [ ] No budget file changes

#### Acceptance Criteria
- [ ] Given a home from release 9.19.1 and no gate setting, when the daemon starts natively, then every credential and grant reads as before and the old file has its fence
- [ ] Given this slice removed from the PR, when slices 1 to 7 build and test, then nothing fails

---

## Risks

1. **Daemon RAM.** The unwrap moves from a child into the daemon. One unwrap process peaked 4.7 MB above `dg --version`. The 033 live-home numbers were 24.3 MB (idle) and 27.1 MB (15 jobs), so the room is 5.7 MB and 2.9 MB. Early signal: the first step of slice 3, before any other work. See RATIFY 4.
2. **Native size.** The measured cost leaves about 230 KB raw and 85 KB zstd on linux-x64. The parser adds more. Front-door RSS follows binary size (engineering learning of 2026-12-08). Early signal: the `native-size` PR comment and `native-ram-budget.ts --gate` on the first push of slice 3.
3. **Backup speed.** `dg backup` runs with the JIT off (`dispatch.ts:27`), and typage is pure JavaScript. A large store can be slow. Early signal: the MiB per second number of slice 2. See RATIFY 3.
4. **Parity of the failure classes.** typage throws on a bad `mlkem768x25519` stanza and continues on a stanza that does not open. A C# reader that orders these in a different way gives a different text. Control: one vector for each class.
5. **Keychain writes from fenced runs.** `DG_KEY_SOURCE=file` does not fence the age identity (contradiction 6). Slices 5 and 6 pass `DG_AGE_IDENTITY`, which stops the keychain backend. Slice 8 pins the gate off in every harness. See RATIFY 1.
6. **The smoke does not use the default identity store.** It passes `DG_AGE_IDENTITY`, so the keychain and DPAPI paths of macOS and Windows are not in the release proof. That code is the code of PR A and does not change here.
7. **BouncyCastle keeps key copies.** Its parameter objects cannot be cleared. The slice 3 summary lists them. `Secret` already holds the identity as a string that cannot be cleared.
8. **Merge order.** Slice 4 turns C# tests red if it merges before slice 3. Control: the `depends_on` of slice 4.
9. **Lockfile conflict.** Dependabot PR #321 changes `bun.lock`. Early signal: a conflict when slice 2 rebases. Take the pin again with `bun install` and keep `age-encryption` exact.
10. **Other platforms.** Size and RAM are measured on linux-x64 only, and only linux-x64 has budget files. Slice 3 records the size of all 6 RIDs.
11. **Flip.** With the default on, the first start after an update moves the real home of every user and makes an identity in the OS keychain. A host with `daemon.native = false` never moves at start. A harness that does not pin the gate starts to move its test homes.

## Rollback

Slices 1 to 7 change no data format. A key or a backup that typage wrote opens with the real age, and the reverse (measured, and held by the vectors). To roll back, revert the PR. A host that moved under this PR with no `age` program then needs age 1.4.0 again at daemon start, because the older build runs it; the line is `could not run age; install age 1.4.0 or later`. Install age, or follow the manual rollback of `docs/runbooks/dg-db.md`. Slice 8 is different: a revert of the default does not move a home back. A moved home stays live and works, because the home state picks the store. Going back to `credentials.db` is the manual runbook procedure, and it loses each credential written after the move.

## Token cost estimate (rough)

| Slice | Engineer | QA | Estimate |
| --- | --- | --- | --- |
| 1 | dg:lore | dg:security | 0.4 to 0.8 M |
| 2 | dg:js | dg:security, dg:qa-perf | 1.5 to 2.5 M |
| 3 | dg:csharp at xhigh | dg:security, dg:qa-perf | 3 to 5 M |
| 4 | dg:js | dg:qa-code, dg:security | 3 to 5 M (Jeepers) |
| 5 | dg:csharp | dg:qa-devops, dg:qa-perf | 1.5 to 2.5 M |
| 6 | dg:devops | dg:qa-devops, dg:security | 0.8 to 1.5 M |
| 7 | dg:js | dg:qa-code | 0.6 to 1.2 M (Jeepers) |
| 8 | dg:js | dg:csharp, dg:security, dg:dba | 1.5 to 2.5 M |

Total: about 12 to 20 M tokens, of which 3.5 to 6 M run on the machine of Jeepers. The fan-out is at most 2 engineers at one time, with 1 or 2 QA agents for each slice. Three Codex review rounds for each change are extra and do not use Claude tokens. Slices 3 and 4 are the token-heavy ones; confirm before they start. I did not measure these numbers.

## Open decisions

No slice of 1 to 7 waits for an answer before it starts, except where a line below says so. Each item names the checkboxes that change with the answer.

- ANSWERED (a), 2026-12-20. RATIFY 1: Must `DG_KEY_SOURCE=file` also keep the age identity out of the OS keychain? — (a) yes: with that value a new identity goes to the 0600 file and a read does no keychain lookup, except that a home with the mark `identity.in-keychain` still reads the keychain, so no host loses its identity / (b) no: leave it as it is — Recommendation: (a). The RAM harness and the smoke already set that variable to fence the keychain (`ram-budget.ts` `fencedEnv`, `native-daemon-smoke.ts:83`), and a headless host gets one switch for both keys. Slices 5 and 6 do not depend on it; they pass `DG_AGE_IDENTITY`. It matters most for slice 8: with the default on, a start that forgets both pins reaches the keychain. If (a): add one rule to `identity.ts` and `AgeIdentityReader.cs`, two rows to `DgDbIdentityParityTests`, and one runbook row; it fits slice 8, or its own small slice before it.
- ANSWERED accept, 2026-12-20. RATIFY 2: Are the five dg-owned texts right as written in slice 2? — accept / edit — Recommendation: accept. Two decrypt texts keep the two runtimes easy to hold equal, and `dg backup verify` already says `is not an age file` before a decrypt. An edit changes the `AGE_TEXT` table of slice 2 and `age.json`; the checkboxes that quote a text (the wrong-identity line of slices 3 and 4, the runbook rows of slice 7) follow the fixture.
- ANSWERED (b), 2026-12-20. RATIFY 3: What if `dg backup create` is slow with the JIT off? — (a) accept the measured speed / (b) keep the JIT for `backup` (one word in the list of `dispatch.ts:27`, and a check of its RAM budget) — Recommendation: decide with the number that slice 2 records; take (b) if a 256 MiB store needs more than 60 seconds. If (b): one more checkbox in slice 4 and one RAM case for `backup create`.
- ⚑ RATIFY 4 (only if the first step of slice 3 measures a live-home peak over 30 MB or a size over the budget): — (a) raise the budget with a `Budget-Increase:` line / (b) the daemon runs its own binary as a short child that opens the key and writes 32 bytes to a pipe, behind the same `IAgeUnwrapper` / (c) stop and plan again — Recommendation: (b) for RAM; it keeps the 30 MB gate and needs no age program. It changes the `DekUnwrap` checkbox of slice 3 and the RAM criteria of slices 3 and 5. For size there is no option but (a) or (c).
- ANSWERED (c), 2026-12-20. RATIFY 5: Where do the license notices ship? — (a) `THIRD_PARTY_NOTICES.md` in the repository only / (b) also as a release asset / (c) also printed by a `dg` command — Recommendation: (a) now, and file an issue for (b). The file covers only adapted source today, no release step ships it, and the other linked packages (noble, nostr-tools, NBitcoin, SQLite) have no notice there. BSD-3-Clause asks for the notice with a binary distribution, so a person must decide this. If (b): one more step in `release.yml`, in slice 6.
- ANSWERED (a), 2026-12-20. RATIFY 6: Must the release smoke also read a credential value in both runtimes? — (a) no: a healthy daemon on a live home in each runtime, as slice 6 has it / (b) yes: the smoke also runs `dg agent start` for a session, `dg credentials set` from stdin, and `dg credentials exec` with a bun check of the value in each runtime — Recommendation: (a). This PR changes the key open, and the field encryption is the code of PR A. The two-runtime value round trip on a live home runs on linux-x64 in `NativeLiveCredentialsTests`. I did not read how `dg agent start` behaves with no browser on a runner, so (b) needs that check first. If (b): three more checkboxes in slice 6.

## Agent Notes
- (2026-12-20, slice 7) `dg notices` prints `THIRD_PARTY_NOTICES.md` byte for byte, also from a compiled binary outside the repo; a spec ties each notice to the pinned version. `notices` has a one-check doctor entry and the allow-rule exemption of `clean` and `completion` (`doctor/registry.ts`, `doctor-coverage.spec.ts`). The runbook keeps `age-keygen -pq` for the optional recovery identity, which is made on another machine, because `dg backup init` only uses the key of this host. The BouncyCastle license is stored with LF endings.
- (2026-12-20, slice 6) `native-daemon-smoke.ts --live` passes on linux-x64 against a local publish: native, then Bun, then native open the same live home with no age program. The six-platform proof needs a `release.yml` dry run on GitHub, which slice 5 or the main loop starts. `release-workflow.spec.ts` joined slice 6 to count the new step.
- (2026-12-20, Codex on slice 4) Rejected: keep the JIT for `daemon __prestart`. The credential move backs up only `credentials.db` (`createBackups(..., only)`), which is a few KB, so typage with the JIT off takes well under a second; the JIT on every daemon start would raise the RSS of each prestart for no gain. Revisit if a credential store grows past a few MiB.
- (2026-12-20, slice 4) `dg backup` keeps the JIT (`BULK_AGE_COMMANDS` in `dispatch.ts`): a 32 MiB backup takes 0.4 s and 76.7 MB with it, and 12.6 s and 49.4 MB without it. Slice 5 needs a RAM case and a budget for `backup create`. On this machine `ram-budget.ts --gate` with a compiled `dg` is over budget in 21 cases, with the same numbers on the base build, so slice 4 does not cause it; slice 5 must check it on CI. `real-age.spec.ts` is deleted and the two specs that used the age program are now `cred-typage.spec.ts` and `migrate-typage.spec.ts`, with the human`s approval after auto mode denied the rename to the slice agent.
- (2026-12-20, slice 3) Real reader, linux-x64: 15,131,376 bytes raw and 5,762,965 zstd (room 168,624 and 67,035). `native-ram-budget.ts --gate` passed 3 of 3. Live home, 5 samples: idle median 24.53 and maximum 24.71 MiB, 15 jobs median 27.46 and maximum 27.68 MiB. A 300 s idle run shows one RSS step of 1.4 to 2.7 MiB at 150 to 180 s, and the base has the same step at 210 to 270 s; all stay under 30 MiB. BouncyCastle keeps uncleared key copies in `MLKemPrivateKeyParameters`, `KeyParameter` and the `ChaCha20Poly1305` engine. HKDF and HMACSHA256 have no `IsSupported` member on net11. One port race failed once in `NativeCredentialsTests.Exec_BindingThatCannotBeUsed_AnswersTheBunText(db/short)` and passed alone.
- (2026-12-20, human) The end goal is all age work in C#, after this PR. This PR keeps its scope. A later spec ports key making, the credential move and `dg backup` to C# with BouncyCastle and removes typage.
- (2026-12-20, slice 2) In `age.json`, `seed` is the hex of the opening identity. For a vector whose name starts with `bad-checksum`, the test changes the last character of the identity line: `Q` becomes `P`, any other becomes `Q`. `dekError: wrongLength` is the key in `identity.json`. Bun refuses a lower-case identity with `badIdentity`; the C# reader does the same through `PqIdentity`, although `Bech32.TryDecode32` accepts lower case.
- (2026-12-20, slice 3 gate) The spike passes, so RATIFY 4 is not asked. linux-x64: 15,122,912 bytes raw and 5,759,006 zstd; the base is 14,929,136 and 5,673,711; the room is 177,088 and 70,994. Live home, 5 samples each, limit 30 MiB (`judge.ts` uses 1,048,576): idle median 24.71 and maximum 26.77 MiB (base 24.34 and 24.48), 15 jobs median 27.54 and maximum 27.67 MiB (base 27.07 and 27.18). These are a floor: the spike has no checksum, no zeroing and one stanza only. Two of five idle samples grew 2.2 and 2.6 MiB; the base grew 0.3 or less. One of two `native-ram-budget.ts --gate` runs of the spike failed and its listener p50 was 144 ms against 48 ms, so run that gate again. The spike diff is `~/.local/state/ai/adhoc/age-native/spike-ram.diff`.
- (2026-12-20, slice 3 gate) A native serve on a fresh live home first runs the Bun `daemon __prestart`, which starts the age program until slice 4 lands. Until then a test without age on `PATH` needs a home whose one-shot already ran. The daemon RAM cases are in `scripts/ram-budget.ts`, not in `native-ram-budget.ts`.

## Issues Remediation
