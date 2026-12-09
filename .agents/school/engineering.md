<!-- Engineering learnings. Max 100 lines. Prune oldest when full. -->
<!-- Format: - [YYYY-MM-DD] one learning per line, concise and actionable -->
<!-- Any agent may add entries. Prune the oldest lines when the file passes 100 lines. -->
- [2026-11-20] A module outside src/pw that imports src/pw must be listed in __tests__/pw/lazy-graph.spec.ts; keep such imports to the light pw/core/states leaf.
- [2026-11-20] A skill that tells users to run a new `dg-skills <cmd>` must name `<cmd>` in its doctor line, or doctor-coverage.spec fails.
- [2026-11-20] `dg-skills update` must run the new release's code through the bin-dir launcher, not an in-process import, or it runs the old release's code.
- [2026-11-20] sources.json holds git and command records: readSources gives git records only; readSourceRecords gives all; marks go through updateMarks.
- [2026-11-20] The job setup wizard specs use setupRig in __tests__/commands/job-setup-kit.ts: a fake daemon for the job routes and a fake client for the credential route.
- [2026-11-20] Open a path that a job can swap (envFile, --setup file) with O_RDONLY | O_NONBLOCK and fstat after the open; a plain open of a FIFO with no writer blocks the daemon thread.
- [2026-11-20] readLine in @dg/common listens for the line event; rl.question loses a last answer that has no newline under Bun.
- [2026-11-20] update clears a job from setupDone when a credential source changes (resetSetupOnSourceChange in job-source.ts); refresh then answers 409 until dg job setup runs.
- [2026-12-04] wl-copy and xclip fork a holder that keeps the pipes open, so run them through runCapture, which returns on exit, never on pipe close.
- [2026-12-07] agentIdentity is the routing and group-key name; friendlyName is the per-session display name. Show agentDisplayName(x) to people and never key storage on it.
- [2026-12-07] A new daemon schema step breaks any spec that opens "CURRENT_SCHEMA_VERSION - 1"; pin the step number a spec is about.
- [2026-12-08] nostr-tools unwrapEvent checks the wrap kind, the seal kind, id and signature, and rumor.pubkey equals seal.pubkey; it never checks the wrap signature or the rumor id. Nip59.Unwrap in C# does the same; the wrap signature check belongs to the relay layer.
- [2026-12-08] A C# builder that draws random keys and nonces needs an internal overload that takes fixed seeds. scripts/phone-fixtures.ts replays the nostr-tools steps with the same seeds, so a C# test compares bytes with the golden wrap.
- [2026-12-08] .NET never sets FileAttributes.Device on Unix and UnixFileMode has no type bits, so a FIFO looks like a normal FileInfo; read the type with statx (Linux) or lstat (macOS), as RegularFiles does.
- [2026-12-08] File.GetLastWriteTimeUtc returns 1601-01-01 for a missing file instead of throwing; call File.GetAttributes first when Bun's statSync ENOENT path must match.
- [2026-12-08] NativeAOT front door RSS follows binary size, not the code path: the 4.6 MB to 9.6 MB growth from the phone listener added 3.7 MB of RSS and 1.2 ms to `dg --version`. Measure `scripts/native-ram-budget.ts` before adding a package that pulls in HttpClient, SslStream or Process.
- [2026-12-08] A single-flight `_running ??= RunAsync()` breaks when RunAsync completes synchronously; the field is assigned after it is already null again. Use a TaskCompletionSource, or `Task.Yield` plus an `_active` flag.
- [2026-12-08] `PhoneDb.AddMessage` prunes files in `files/` that no message row references. A test that writes a staged file must add the message row first.
- [2026-12-08] SQLitePCLRaw ships `libe_sqlite3` only as a shared library, so the native dg needs it beside the binary. Catch DllNotFoundException and TypeInitializationException at the open and answer NotNative so the front door falls back to Bun.
- [2026-12-08] The Bun listener resolves a dg CLI session each time it makes or deletes a vault period key. The native SessionCredentialClient does the same. A key read that fails or is malformed must throw, never read as absent, or the make step overwrites a live key.
- [2026-12-08] A phone.db message id is the wrap id, not the rumor id. Hook payload ids follow it. A real-clock test cannot reuse fixture wraps near 1_800_000_000: the listener drops them as ahead of the clock.
- [2026-12-08] A PeriodicTimer worker that calls work() with no per-tick catch ends on the first throw and faults its task; catch and log each tick, or PHI pruning stops until restart. A test can break one table with ALTER TABLE ... RENAME and rename it back.
- [2026-12-08] .NET Process.Start looks for a bare program name in the app directory and the cwd before PATH; Bun spawn (execvp) searches PATH only. Resolve every spawned program with `ExecutableLookup.Which` and start the full path, or a planted file in the cwd runs.
- [2026-12-08] FileInfo.Exists is true for a FIFO, and File.ReadAllBytes of a FIFO with no writer blocks forever. Where Bun checks `lstat().isFile()`, use `RegularFiles.Is`, not `LinkTarget is null`.
- [2026-12-08] CreateLinkedTokenSource leaves a registration on the parent until the linked source is disposed; Cancel alone does not remove it. Dispose a per-generation linked source, and read its Token before you start tasks that capture it, because Token throws after Dispose.
- [2026-12-09] Front door RSS: Assembly.GetCustomAttribute (reflection) cost 1.2 MB and the DI container plus FrozenDictionary cost about 1 MB more; the version is baked in by Dg.Routing.csproj and Dg.Cli builds its commands by hand. Probe a stage by exiting early and read ru_maxrss through the budget script helper.
