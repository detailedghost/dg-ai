<!-- Performance learnings. Max 100 lines. Prune oldest when full. -->
<!-- Format: - [YYYY-MM-DD] one learning per line, concise and actionable -->
<!-- Any agent may add entries. Prune the oldest lines when the file passes 100 lines. -->
- [2026-11-23] Measure peak RSS with `bun scripts/ram-budget.ts --dg <compiled dg>`; Bun.spawn uses vfork, so a child's ru_maxrss starts at the parent's peak. The harness spawns through a small Python helper.
- [2026-11-23] A freshly written binary maps large folios and reads about 16 MB higher; drop its page cache (`dd iflag=nocache count=0`) before measuring.
- [2026-11-23] Most of a dg process's RSS is JSC code pages. The JIT tiers alone cost 7 to 30 MB; long-running commands re-exec with BUN_JSC_useJIT=0 (ADR 0056).
- [2026-11-23] A dynamic `import("@dg/common")` keeps the whole barrel, zod included; import the leaf subpath instead.
- [2026-11-23] Importing node:crypto costs about 5 MB; use the global `crypto.randomUUID()` or `Bun.CryptoHasher` on startup paths.
- [2026-11-23] Import nostr-tools by subpath; the index pulls nip04 and the noble AES tables.
- [2026-11-23] `require()` of a package keeps it in the importer's chunk; use `await import()` for heavy drivers.
- [2026-11-23] `Bun.YAML.parse` is native; the `yaml` package plus the JIT cost adr lint about 12 MB.
- [2026-11-25] C# front door: measure allocations with GC.GetAllocatedBytesForCurrentThread over N calls after a warmup; pin the result as a ceiling in a test through native/tests/Shared/AllocationProbe.cs. Use TotalBytesPerOp in a non-parallel collection when the path awaits, because continuations run on pool threads.
- [2026-11-25] C# hot paths: PathFlavor and config key checks work on spans with stackalloc (ArrayPool above 512 chars); JsonProperty.NameEquals(u8) avoids a string per JSON property; cache SpellingTable per locale.
- [2026-11-25] ProcessEnvironment.Capture cannot go below the runtime's Hashtable snapshot (about 30 KB); keep callers from capturing twice.
- [2026-11-25] Heap leak tests: `bun:jsc` heapStats after two `Bun.gc(true)`, median slope of the last 3 batches over 1500 B/iteration fails (`@dg/dg-daemon/heap-slope`). Single batches swing by 2 MB, so never gate on one.
- [2026-11-25] The fake phone pool keeps every filter and relay list; use a recording-free pool in heap tests or the fixture looks like a listener leak. Listener id sets plateau at STRANGER_ID_LIMIT (10000), about 3.7 MB.
- [2026-11-25] SessionRegistry keeps closed records for 10 minutes by design; a session churn probe grows until `reapExpired` runs.
- [2026-12-08] NativeAOT front door RSS grows with linked code: with Dg.Phone rooted, `dg hooks run` idles at 10.97 MB (5.79 MB file-backed dg pages, 2.62 MB anonymous). `IlcDehydrate=false` is 1.6 MB worse, so keep dehydration; the cost falls only with less linked code.
- [2026-12-23] The native RAM gate copies dg and libe_sqlite3 with 4 KiB writes (`stageBinary`) before it measures. The same bytes read 13.0 to 15.7 MB for `dg --version` by page-cache state: a big write or a sequential read (the size step runs `zstd -19 -c` on the fresh binary) builds large folios and a fault maps a whole folio. Evicting instead leaves readahead folios and +0.5 MB.
- [2026-12-23] The runner image moves native RSS with no code change. The ubuntu-24.04 and ubuntu-26.04 images both run kernel 7.0 azure, so the large-folio effect is the same on both. In a local sandbox with each image userland (24.04: glibc 2.39, OpenSSL 3.0; 26.04: glibc 2.43, OpenSSL 3.5), one binary read 0.25 to 0.3 MB lower on 24.04 for the front door, 1.3 to 2.4 MB lower for the listener and 2.3 to 2.6 MB lower for the loaded listener. Large folios of the system libc, libm and ld.so add up to 0.6 MB on 26.04 and 0.15 MB on 24.04, and no script can stage them. After a runner move, re-measure and let budget-lower.yml lower the budgets.
