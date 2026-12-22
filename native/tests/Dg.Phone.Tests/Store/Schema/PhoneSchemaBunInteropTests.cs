#pragma warning disable xUnit1051
using System.Diagnostics;
using Dg.Phone.Store.Schema;

namespace Dg.Phone.Tests.Store.Schema;

public sealed class PhoneSchemaBunInteropTests : IDisposable
{
    private const string Gate = """
        import { existsSync, writeFileSync } from "node:fs";
        import { join } from "node:path";
        import { PhoneDb } from "__DB_MODULE__";
        const [dir, ready, go] = process.argv.slice(2);
        writeFileSync(ready, "");
        while (!existsSync(go)) {}
        PhoneDb.openAt(join(dir, "phone.db"), dir, () => 1_800_000_000).close();
        """;

    private const string Probe = """
        import { Database } from "bun:sqlite";
        const db = new Database(process.argv[2]);
        db.run("PRAGMA busy_timeout = 0");
        try {
          db.run("BEGIN IMMEDIATE");
        } catch {
          process.exit(0);
        }
        process.exit(4);
        """;

    private const string Accept = """
        import { join } from "node:path";
        import { PhoneDb } from "__DB_MODULE__";
        const dir = process.argv[2];
        const db = PhoneDb.openAt(join(dir, "phone.db"), dir, () => 1_800_000_000);
        db.putKey({ id: "default", nsec: null, in_store: 1 });
        db.insertContact({ npub: "npub1interop", handle: "interop", relays: "[]", key_id: "default", added_at: 1_800_000_000, via: "invite", origin_npub: null, runtime: null });
        db.addMessage({ id: "m1", direction: "in", ts: 1_800_000_000, sender: "npub1interop", contact: "npub1interop", text: "hello", call: 0, ext: "agent", peer_ext: "peer" });
        db.putIdentity("agent", "default", "bun");
        db.touchContactExt("npub1interop", "peer", 1_800_000_000);
        const rows = db.recentMessages(10).length;
        const ids = db.listIdentities().length;
        db.close();
        if (rows !== 1 || ids !== 1) process.exit(3);
        """;

    private readonly SchemaRig _rig = new();

    public void Dispose() => _rig.Dispose();

    internal static string? FindBun()
    {
        var path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var dir in path.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            var candidate = Path.Combine(dir, OperatingSystem.IsWindows() ? "bun.exe" : "bun");
            if (File.Exists(candidate))
                return candidate;
        }
        var home = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
            ".bun",
            "bin",
            "bun"
        );
        return File.Exists(home) ? home : null;
    }

    internal static string DbModule()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var candidate = Path.Combine(dir.FullName, "pkg", "dg-agent", "src", "phone", "db.ts");
            if (File.Exists(candidate))
                return candidate.Replace('\\', '/');
        }
        throw new InvalidOperationException("pkg/dg-agent/src/phone/db.ts not found above the test binary");
    }

    private Process Start(string bun, string template, string name, params string[] args)
    {
        var script = Path.Combine(_rig.Dir, $"{name}.ts");
        File.WriteAllText(script, template.Replace("__DB_MODULE__", DbModule(), StringComparison.Ordinal));
        var info = new ProcessStartInfo(bun) { UseShellExecute = false, WorkingDirectory = _rig.Dir };
        foreach (var arg in new[] { "run", script }.Concat(args))
            info.ArgumentList.Add(arg);
        return Process.Start(info)!;
    }

    [Fact]
    public async Task Migrate_BunAndNativeOpenOneVersionFiveFile_EachStepRunsOnceAndTheResultMatchesTheGolden()
    {
        var bun = FindBun();
        Assert.SkipWhen(bun is null, "bun is not installed");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        var golden = SchemaRig.Golden("from-5");
        for (var round = 0; round < 16; round++)
        {
            var dir = Directory.CreateDirectory(Path.Combine(_rig.Dir, $"round-{round}")).FullName;
            var dbPath = Path.Combine(dir, "phone.db");
            var fresh = new SchemaRig();
            fresh.Seed(SchemaRig.Case("from-5"));
            File.Move(fresh.DbPath, dbPath);
            fresh.Dispose();
            var ready = Path.Combine(dir, "ready");
            var go = Path.Combine(dir, "go");
            using var child = Start(bun!, Gate, $"gate-{round}", dir, ready, go);
            try
            {
            while (!File.Exists(ready))
            {
                Assert.False(child.HasExited, "the Bun child exited before it was ready");
                await Task.Delay(5, timeout.Token);
            }

            File.WriteAllText(go, "");
            var head = Stopwatch.StartNew();
            while (head.Elapsed < TimeSpan.FromMicroseconds(round * 250))
                Thread.SpinWait(50);
            var outcome = PhoneSchema.Migrate(dbPath, dir);
            await WaitOrKill(child, timeout.Token);

            ((Migrated)outcome).Connection.Dispose();
            Assert.Equal(0, child.ExitCode);
            using var connection = SchemaRig.Raw(dbPath, Microsoft.Data.Sqlite.SqliteOpenMode.ReadOnly);
            Assert.Equal(golden, SchemaRig.Dump(connection));
            }
            finally
            {
                Reap(child);
            }
        }
    }

    [Fact]
    public async Task Migrate_NewDatabase_IsAcceptedByTheBunPhoneDb()
    {
        var bun = FindBun();
        Assert.SkipWhen(bun is null, "bun is not installed");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        ((Migrated)PhoneSchema.Migrate(_rig.DbPath, _rig.Dir)).Connection.Dispose();

        using var child = Start(bun!, Accept, "accept", _rig.Dir);
        try
        {
            await WaitOrKill(child, timeout.Token);

            Assert.Equal(0, child.ExitCode);
            Assert.Equal(PhoneSchema.Latest, VersionOf(_rig.DbPath));
        }
        finally
        {
            Reap(child);
        }
    }

    [Fact]
    public async Task EnsurePrivate_AnotherConnectionHoldsTheWriteLock_AnotherProcessStillSeesIt()
    {
        var bun = FindBun();
        Assert.SkipWhen(bun is null, "bun is not installed");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(60));
        _rig.Seed(SchemaRig.Case("from-0"));
        using var holder = SchemaRig.Raw(_rig.DbPath, Microsoft.Data.Sqlite.SqliteOpenMode.ReadWrite);
        SchemaRig.Exec(holder, "BEGIN IMMEDIATE");

        PhoneSchema.EnsurePrivate(_rig.DbPath, _rig.Dir);

        using var child = Start(bun!, Probe, "probe", _rig.DbPath);
        try
        {
            await WaitOrKill(child, timeout.Token);
            Assert.Equal(0, child.ExitCode);
        }
        finally
        {
            Reap(child);
        }
    }

    private static void Reap(Process child)
    {
        if (child.HasExited)
            return;
        child.Kill(entireProcessTree: true);
        child.WaitForExit();
    }

    private static async Task WaitOrKill(Process child, CancellationToken token)
    {
        try
        {
            await child.WaitForExitAsync(token);
        }
        catch (OperationCanceledException)
        {
            child.Kill(entireProcessTree: true);
            throw;
        }
    }

    private static long VersionOf(string path)
    {
        using var connection = SchemaRig.Raw(path, Microsoft.Data.Sqlite.SqliteOpenMode.ReadOnly);
        return SchemaRig.Scalar(connection, "PRAGMA user_version");
    }
}
