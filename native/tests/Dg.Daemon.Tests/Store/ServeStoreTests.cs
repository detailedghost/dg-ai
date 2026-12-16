using System.Security.Cryptography;
using System.Text;
using Dg.Core.Abstractions;
using Dg.Core.Json;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Store;

public sealed class ServeStoreTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    private static void CreateAtVersion(StoreHome home, int version)
    {
        Directory.CreateDirectory(home.Paths.DaemonDir);
        using var raw = RawDb.Create(home.DbPath);
        RawDb.Run(raw, "CREATE TABLE placeholder (id INTEGER PRIMARY KEY) STRICT");
        RawDb.Run(raw, $"PRAGMA user_version = {version}");
    }

    [Fact]
    public async Task Serve_HomeWithAnUnackedClaim_RecoversItAtBootAndStatusReportsTheRealKeySourceAndVersion()
    {
        await using var run = new ServeRun(start: false);
        using var home = StoreHome.Over(run.Env);
        using (var rig = StoreRig.Open(home))
        {
            rig.InsertMessage("boot-session", "boot-1", "user", "claimed before the crash");
            Assert.Equal("boot-1", rig.ClaimNext("boot-session")?.Id);
        }
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        run.Start();
        await run.WaitForPidFileAsync();

        var status = JsJson.Parse(Encoding.UTF8.GetBytes(await run.GetAsync("/status")));
        await run.SignalAndWaitAsync();

        Assert.Equal("file", status.Text("keySource"));
        Assert.Equal(16, status.At("versions").Long("userVersion"));
        using var after = StoreRig.Open(home);
        Assert.Equal("boot-1", after.ClaimNext("boot-session", DateTimeOffset.UtcNow)?.Id);
    }

    [Fact]
    public async Task Serve_DatabaseAboveSixteen_ExitsOneWithTheForwardOnlyText()
    {
        await using var run = new ServeRun(start: false);
        using var home = StoreHome.Over(run.Env);
        CreateAtVersion(home, 17);
        run.Start();

        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Contains("dg daemon: " + ForwardOnlyVersionException.Format(17, 16), run.Stderr, StringComparison.Ordinal);
        Assert.Null(run.PidFileNow());
    }

    [Fact]
    public async Task Serve_DatabaseBelowSixteen_LeavesTheFileToTheOneShotAndWritesNoSidecarBeforeIt()
    {
        var seen = new List<(string Hash, bool Wal, bool Shm)>();
        ServeRun? holder = null;
        var runner = new FakeCoreRunner(_ =>
        {
            var paths = FakeCoreRunner.PathsOf(holder!.Env);
            seen.Add((Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(paths.DbPath))), File.Exists(paths.DbPath + "-wal"), File.Exists(paths.DbPath + "-shm")));
            return 78;
        });
        await using var run = new ServeRun(start: false, runner: runner);
        holder = run;
        using var home = StoreHome.Over(run.Env);
        CreateAtVersion(home, 15);
        var hash = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(home.DbPath)));
        run.Start();

        var exit = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(78, exit);
        Assert.Equal([(hash, false, false)], seen);
        Assert.Null(run.PidFileNow());
    }
}
