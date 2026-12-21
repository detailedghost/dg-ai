# dg links age libraries and runs no age program

Status: Accepted (not yet implemented: spec 035 slices 2 to 8 build it)
Date: 2026-12-20
Topic: Security

This record replaces three parts of [ADR 0071](0071-one-dg-db-with-field-encryption-and-an-age-post-quantum-key.md) and leaves the rest of it as
it is. The plan is `.agents/spec/035_native_age/plan.md`. The human approved it on 2026-12-20.

## Context

- ADR 0071 makes age a child process in both runtimes. `spawnAge` in `pkg/dg-daemon/src/dgdb/age.ts` and `AgeRunner` in
  `native/src/Dg.Daemon/DgDb/AgeRunner.cs` start the `age` program. C# has the read side only.
- That choice leaves three parts of ADR 0071 that this record replaces:
  1. The contract "age is a child process with a fixed argument contract, in both runtimes; no library is linked" (line 103).
  2. The supply of age: a pinned age in the installers, and age 1.4.0 or later on the host (lines 11, 46, 143 and 226).
  3. Key reads: `age -d` with the identity on stdin, the `age` binary for backups, and "each daemon start needs age" (lines 43, 82 and 144).
- Every host that moves its credentials to dg.db needs an `age` program on `PATH` at each daemon start. A host without it stops with
  `could not run age; install age 1.4.0 or later`.
- No installer file names age today. Nothing leaves the installers, because nothing was in them. The texts that promise it are lines of
  ADR 0071 and row B of `.agents/spec/033_single_dg_db/plan.md`.
- The file format is not the problem. `mlkem768x25519` is the age post-quantum format, and both libraries below read and write it.

## Decision

Both runtimes link an age library. dg starts no `age` program, except in tests.

- **The format stays.** Files and identities stay `mlkem768x25519`: recipients start with `age1pq1`, identities with
  `AGE-SECRET-KEY-PQ-`. A key or a backup that a library writes opens with the real age, and the reverse.
- **Bun uses `age-encryption` (typage) 0.3.1, at an exact pin.** It runs all six operations: make a key, wrap, unwrap, encrypt a
  backup, decrypt a backup and read a recipient. It brings one new package, `@noble/post-quantum` 0.5.4.
- **C# links BouncyCastle.Cryptography 2.7.0 and only opens the data key.** The reader parses one age header and opens one STREAM
  chunk. It never opens a backup file. C# never makes a key, wraps, backs up or migrates.
- **The BCL covers HKDF and HMAC-SHA256 only.** BouncyCastle covers ML-KEM-768, X25519, SHAKE256, SHA3-256 and ChaCha20-Poly1305 on every
  platform. There is one code path and no runtime fallback.
- **No installer ships age.**
- **CI keeps the pinned real age on linux-x64.** It is the interop anchor: the real age writes and a library reads, and the reverse.
  `DG_AGE_DIR` and `DG_REQUIRE_AGE` stay as test-only names that locate it. No product code reads them.
- **Key making, wrap, backup and migration stay in TypeScript.** This keeps ADR 0071 and ADR 0070 as they are.
- **Errors keep their texts.** The texts live in `pkg/common/fixtures/dgdb/age.json`, and each runtime asserts them. No library error text
  reaches a user.
- **The 4,096-byte cap stays on the plaintext.** That is where the code has it today. The wrapped input gets no new cap.
- **Two decisions of the human, 2026-12-20.** Both are decided here and neither is built yet:
  - `DG_KEY_SOURCE=file` also keeps a new age identity out of the OS keychain. Today the age identity store ignores that variable. Slice 8
    builds it.
  - The license notices for typage (BSD-3-Clause) and BouncyCastle (MIT) are in `THIRD_PARTY_NOTICES.md`, and a `dg` command prints them
    (`dg notices`). No release asset carries them. Slice 7 builds it.
- **The gate default stays off in this record.** `DG_DB_MIGRATE` and `[db] migrate` keep their default of off. Slice 8 of the plan turns the
  default on as a removable last slice, and a later record or an amendment of this one states that change.

### What the measurements say

All numbers are linux-x64, from one run each unless a line says otherwise. The other five platforms are not measured. Slice 3 records the raw
size on each of the six runtime identifiers, and only linux-x64 has budget files.

| What | Number | Source |
| --- | --- | --- |
| BouncyCastle 2.7.0 in the NativeAOT `dg`, raw | +198,016 bytes (14,871,792 to 15,069,808) | size spike of 2026-12-19, same CI publish flags |
| Same, zstd | +86,594 bytes (5,658,470 to 5,745,064) | size spike |
| Budget of `native/budgets/native-linux-x64.json` | 15,300,000 raw, 5,830,000 zstd | size spike |
| Room left under the budget | 230,192 raw, 84,936 zstd, before the parser | computed from the two lines above |
| One unwrap child process of the real age | 4.7 MB peak above `dg --version` | plan, Risks 1 |
| C# daemon on a live home, with the child process | 24.3 MB idle, 27.1 MB with 15 jobs (limit 30 MB) | spec 033 slice 9 |
| typage backup speed, JIT off | 1.7 to 2.3 MiB/s | plan, RATIFY 3 |
| typage backup speed, JIT on | 44 to 98 MiB/s | plan, RATIFY 3 |
| Peak RSS of a backup, JIT off | 40 MB at 4 MiB and at 32 MiB | plan, RATIFY 3 |
| Peak RSS of a backup, JIT on | 69 MB at 4 MiB, 73 MB at 32 MiB | plan, RATIFY 3 |

- The size spike decrypted a file from age 1.4.0 made with a `-pq` key, and a wrong identity failed. The spike code is not production code.
- The daemon peak with the library in process is not measured. The first step of slice 3 measures it. If a live-home peak is over 30 MB, or
  the size is over the budget, the work stops and the human decides.
- A 256 MiB store needs about 2 minutes with the JIT off. So `dg backup` keeps the JIT on, and slice 4 changes `dispatch.ts` for it.
- The size of the typage chunk in the Bun build and its effect on the patch size against the last release (`patchBytes` in
  `scripts/lean-budgets.json`) are not recorded here.

### End goal

The human decided on 2026-12-20 that all age work runs in C# in the end. This record is a step to that goal. When key making, the credential move and `dg backup` move to C# in later work, they use BouncyCastle there, and typage and `age-lib.ts` go away. A later record replaces the Bun part of this one.

### Gate default

The gate `DG_DB_MIGRATE` and `[db] migrate` are on by default, from spec 035 slice 8. ADR 0071 said "default off"; this section replaces that one word.

- No setting means the credential move runs at the first native start, when the Bun one-shot finds a home that is not live.
- `DG_DB_MIGRATE=0` or `db.migrate = false` turns it off. A value or a `config.toml` that does not parse keeps its old meaning: one skip line in Bun, off in C#.
- A host with `daemon.native = false` still never runs the one-shot at start.
- Every test harness that starts a daemon sets `DG_DB_MIGRATE=0`, unless the run tests the move.
- The change is its own slice, so it can be removed or moved to a later PR with no change to slices 1 to 7.

## Consequences

- **Good:** a host needs no `age` program. The daemon start no longer fails with `could not run age`, and no installer needs to carry one.
- **Good:** the unwrap runs in the daemon process, so no secret goes through a pipe or a temp file, and no child runs at each start.
- **Good:** the vectors in `age.json` pin both runtimes to the same behavior, including which failure gives which text.
- **Bad:** the native binary grows by about 198 KB raw and 87 KB zstd on linux-x64, and the daemon gains the memory of the unwrap. The room is
  small: 5.7 MB at idle and 2.9 MB with 15 jobs under the 30 MB limit, shared with the parser.
- **Bad:** BouncyCastle parameter objects keep key copies that the reader cannot clear. The slice 3 summary lists them. `Secret` already holds
  the identity as a string that cannot be cleared.
- **Bad:** typage is pure JavaScript. A backup is slow with the JIT off, so `dg backup` runs with it on and pays the memory.
- **Bad:** dg now owns two parsers of the age header, one in each runtime. The vectors and the real-age anchor are the control.
- **Bad:** a revert of the PR sends a moved host back to a build that needs the `age` program again. Rollback is in the plan.
- **Neutral:** ADR 0071 keeps its other decisions: one dg.db, field envelopes, the recipients file, the identity places, the gate, the fence
  and the manual rollback.

## Diagram

```mermaid
flowchart TD
    subgraph Bun["Bun (pkg/dg-daemon)"]
        L["age-lib.ts: the only import of age-encryption"]
        O["make key, wrap, unwrap, backup, restore, recipient"]
        O --> L
    end
    subgraph Native["C# (native/src/Dg.Daemon)"]
        U["AgeUnwrapper: opens the data key only"]
        BC["BouncyCastle 2.7.0 + BCL HKDF and HMAC-SHA256"]
        U --> BC
    end
    DB[("state/dg.db: core_meta.dek_wrapped")]
    L -->|"writes and reads"| DB
    U -->|"reads"| DB
    V["pkg/common/fixtures/dgdb/age.json: vectors and error texts"] -.->|"asserted by"| L
    V -.->|"asserted by"| U
    R["pinned real age, linux-x64 CI only"] -.->|"interop tests"| L
    R -.->|"interop tests"| U
```

## Other options

- **Keep the child process** (ADR 0071 as written). Smallest change, but every moved host needs age 1.4.0 and a ship step in the
  installers, and each daemon start runs a program.
- **Ship the age binary in the installers.** It closes the gap for users, but adds a pinned binary per platform to six installs, and the
  daemon still starts a child at each start.
- **Use the BCL for every primitive it supports.** The BCL types for ML-KEM, SHA3 and SHAKE have an `IsSupported` member, so they work
  only on some platforms. That needs a runtime fallback, which means two code paths to test on six platforms. HKDF and HMAC-SHA256 have no
  such member (slice 3 confirms this against the net11 SDK), so they stay in the BCL.
- **Write a full age writer in C#.** C# never makes, wraps or backs up (ADR 0071), so a writer adds size for no caller.

## References

- [pkg/dg-daemon/src/dgdb/age.ts](../../pkg/dg-daemon/src/dgdb/age.ts)
- `native/src/Dg.Daemon/DgDb/AgeRunner.cs` (slice 3 removes it)
- `pkg/common/fixtures/dgdb/age.json` (slice 2 adds it)
- `.agents/spec/035_native_age/plan.md`
- `.agents/spec/033_single_dg_db/plan.md`
- [ADR 0071](0071-one-dg-db-with-field-encryption-and-an-age-post-quantum-key.md), [ADR 0070](0070-the-daemon-runs-native.md) and
  [ADR 0058](0058-dg-moves-to-c-nativeaot-in-stages.md)
