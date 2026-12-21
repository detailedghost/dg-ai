---
covers: ["pkg/dg-daemon/src/dgdb/age*.ts","native/src/Dg.Daemon/DgDb/Age*.cs","native/src/Dg.Core/Credentials/Bech32.cs","scripts/pin-age.ts"]
---

[ADR 0073](../../docs/adr/0073-dg-links-age-libraries-and-runs-no-age-program.md)

- Import `age-encryption` only in `pkg/dg-daemon/src/dgdb/age-lib.ts`, and reach it with `await import()`.
- Start no `age` program from dg code. Tests may start the pinned real age, found through `DG_AGE_DIR` and `DG_REQUIRE_AGE`; no file under `pkg/*/src`, `native/src` or `docs` reads them.
- C# opens a data key only. It never makes a key, wraps, backs up or migrates. Key making, wrap, backup and migration stay in TypeScript.
- Keep the format `mlkem768x25519`. Refuse any other recipient or identity.
- In the C# reader use BouncyCastle.Cryptography 2.7.0 for ML-KEM-768, X25519, SHAKE256, SHA3-256 and ChaCha20-Poly1305. The BCL covers `HKDF`, `HMACSHA256` and `CryptographicOperations` only. Add no runtime fallback.
- Pin `age-encryption` 0.3.1 exactly. Install no `age` binary in the installers.
- Never show a library error text to a user. Every error text lives in `pkg/common/fixtures/dgdb/age.json`.
- Keep the 4,096-byte cap on the plaintext of an unwrap. Put no new cap on the wrapped input.
- Clear key bytes with `CryptographicOperations.ZeroMemory`, and never put a key byte or an identity in a `ToString`.
- Never put the identity itself in argv, an env value, a log or a temp file. `DG_AGE_IDENTITY` holds a path, not the key.
- `DG_KEY_SOURCE=file` also keeps a new age identity out of the OS keychain (decided 2026-12-20, built in spec 035 slice 8).
- The license notices for typage and BouncyCastle are in `THIRD_PARTY_NOTICES.md` and `dg notices` prints them (decided 2026-12-20, built in spec 035 slice 7).
- The gate `DG_DB_MIGRATE` is on by default (decided 2026-12-20, built in spec 035 slice 8). A harness that starts a daemon sets `DG_DB_MIGRATE=0`, unless it tests the move.
