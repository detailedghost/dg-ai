using System.Collections.Immutable;
using System.Text.Json;
using Dg.Core.Daemon;
using Dg.Daemon.Commands;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Commands;
using Dg.Daemon.Track;

namespace Dg.Daemon.Tests.Track;

public sealed class DaemonTrackSchedulerTests
{
    [Fact]
    public async Task Add_WritesADisabledFeedJobAndRemoveDeletesIt()
    {
        using var rig = new LifecycleRig();
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        await File.WriteAllTextAsync(
            rig.Paths.DaemonConfigPath,
            """{"jobsVersion":2,"jobs":{}}""",
            TestContext.Current.CancellationToken
        );
        var cwd = rig.Paths.StateDir;
        Directory.CreateDirectory(cwd);
        var scheduler = new DaemonTrackScheduler(() => Host(rig));
        var spec = new TrackJobSpec(
            "track-t1",
            "5m",
            "sentinel",
            cwd,
            [Environment.ProcessPath!, "track", "check", "t1", "--items", "--state", cwd]
        );

        var added = await scheduler.AddAsync(spec, TestContext.Current.CancellationToken);

        Assert.True(added.Ok, added.Detail);
        using var document = JsonDocument.Parse(
            await File.ReadAllTextAsync(
                rig.Paths.DaemonConfigPath,
                TestContext.Current.CancellationToken
            )
        );
        var job = document.RootElement.GetProperty("jobs").GetProperty("track-t1");
        Assert.True(job.GetProperty("feed").GetBoolean());
        Assert.Equal("sentinel", job.GetProperty("notify").GetString());
        Assert.Equal("5m", job.GetProperty("every").GetString());
        Assert.False(job.GetProperty("enabled").GetBoolean());
        Assert.False(File.Exists(rig.Paths.PidPath));
        Assert.Equal(cwd, job.GetProperty("cwd").GetString());
        var argv = job.GetProperty("argv");
        Assert.Equal(Environment.ProcessPath, argv[0].GetString());
        Assert.Equal("track", argv[1].GetString());
        Assert.Equal("check", argv[2].GetString());
        Assert.Equal("t1", argv[3].GetString());
        Assert.Equal("--items", argv[4].GetString());
        Assert.Equal("--state", argv[5].GetString());
        Assert.Equal(cwd, argv[6].GetString());

        var removed = await scheduler.RemoveAsync(
            "track-t1",
            TestContext.Current.CancellationToken
        );

        Assert.True(removed.Ok, removed.Detail);
        using var after = JsonDocument.Parse(
            await File.ReadAllTextAsync(
                rig.Paths.DaemonConfigPath,
                TestContext.Current.CancellationToken
            )
        );
        Assert.False(after.RootElement.GetProperty("jobs").TryGetProperty("track-t1", out _));
    }

    [Fact]
    public async Task Rewrite_KeepsAnEnabledJobEnabled()
    {
        using var rig = new LifecycleRig();
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        await File.WriteAllTextAsync(
            rig.Paths.DaemonConfigPath,
            """{"jobsVersion":2,"jobs":{}}""",
            TestContext.Current.CancellationToken
        );
        var cwd = rig.Paths.StateDir;
        Directory.CreateDirectory(cwd);
        var scheduler = new DaemonTrackScheduler(() => Host(rig));
        var spec = new TrackJobSpec(
            "track-t1",
            "5m",
            "sentinel",
            cwd,
            [Environment.ProcessPath!, "track", "check", "t1", "--items", "--state", cwd]
        );
        Assert.True((await scheduler.AddAsync(spec, TestContext.Current.CancellationToken)).Ok);
        var path = rig.Paths.DaemonConfigPath;
        var node = System.Text.Json.Nodes.JsonNode.Parse(
            await File.ReadAllTextAsync(path, TestContext.Current.CancellationToken)
        )!;
        node["jobs"]!["track-t1"]!["enabled"] = true;
        await File.WriteAllTextAsync(
            path,
            node.ToJsonString(),
            TestContext.Current.CancellationToken
        );

        Assert.True(
            await scheduler.ReadEnabledAsync("track-t1", TestContext.Current.CancellationToken)
        );
        Assert.True(
            (await scheduler.RemoveAsync("track-t1", TestContext.Current.CancellationToken)).Ok
        );
        var rewritten = spec with { Every = "15m", Enabled = true };
        Assert.True(
            (await scheduler.AddAsync(rewritten, TestContext.Current.CancellationToken)).Ok
        );

        using var document = JsonDocument.Parse(
            await File.ReadAllTextAsync(
                rig.Paths.DaemonConfigPath,
                TestContext.Current.CancellationToken
            )
        );
        var job = document.RootElement.GetProperty("jobs").GetProperty("track-t1");
        Assert.True(job.GetProperty("enabled").GetBoolean());
        Assert.Equal("15m", job.GetProperty("every").GetString());
    }

    [Fact]
    public async Task Add_UnmigratedConfig_DoesNotStartADaemon()
    {
        using var rig = new LifecycleRig();
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        var scheduler = new DaemonTrackScheduler(() => Host(rig));
        var spec = new TrackJobSpec(
            "track-t1",
            "5m",
            "sentinel",
            rig.Paths.StateDir,
            [Environment.ProcessPath!, "track", "check", "t1"]
        );

        var added = await scheduler.AddAsync(spec, TestContext.Current.CancellationToken);

        Assert.False(added.Ok);
        Assert.Contains("not migrated", added.Detail, StringComparison.Ordinal);
        Assert.False(File.Exists(rig.Paths.PidPath));
    }

    private static JobHost Host(LifecycleRig rig) =>
        new()
        {
            Lifecycle = rig.Host,
            Loopback = new LoopbackHttp(),
            OpenStore = () => new EmptyStore(),
            StoreAvailable = () => true,
            IsTerminal = () => false,
            ReadLine = (_, _) => ValueTask.FromResult<string?>(null),
            OnInterrupt = _ => new MemoryStream(),
            Delay = (_, _) => Task.CompletedTask,
            Zone = TimeZoneInfo.Utc,
        };

    private sealed class EmptyStore : IJobStore
    {
        public StoredJob? JobByLabel(string label) => null;

        public ImmutableArray<StoredJob> UnmovedJobs() => [];

        public bool DeleteJob(string id) => false;

        public void Dispose() { }
    }
}
