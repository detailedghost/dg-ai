using System.Text.Json;
using Dg.Core.Files;
using Dg.Core.Paths;
using Dg.Daemon.Gate;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Gate;

public sealed class BreakerStoreTests : IDisposable
{
    private const string Version = "9.9.9-fixture";
    private readonly string _root = Directory.CreateTempSubdirectory("dg-breaker-").FullName;
    private readonly DgPaths _paths;

    public BreakerStoreTests()
    {
        var env = new Dictionary<string, string?>
        {
            ["HOME"] = Path.Combine(_root, "home"),
            ["DG_HOME"] = Path.Combine(_root, "dg"),
            ["XDG_CONFIG_HOME"] = Path.Combine(_root, "home", ".config"),
            ["XDG_DATA_HOME"] = Path.Combine(_root, "home", ".local", "share"),
            ["XDG_STATE_HOME"] = Path.Combine(_root, "home", ".local", "state"),
            ["XDG_CACHE_HOME"] = Path.Combine(_root, "home", ".cache"),
            ["XDG_RUNTIME_DIR"] = Path.Combine(_root, "run"),
            ["DG_PATH_FENCE"] = _root,
        };
        _paths = DgPaths.Resolve(DgPathSeams.Current(env)).GetOrThrow();
        Directory.CreateDirectory(_paths.DaemonDir);
    }

    private string FilePath => Path.Combine(_paths.DaemonDir, "native-starts.json");

    public void Dispose() => Directory.Delete(_root, recursive: true);

    [Fact]
    public void PathFor_IsNativeStartsJsonInTheDaemonDirectory()
    {
        Assert.Equal(FilePath, BreakerStore.PathFor(_paths));
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("")]
    [InlineData("[1,2,3]")]
    [InlineData("{\"version\":1,\"starts\":\"x\",\"open\":\"y\"}")]
    [InlineData("{\"version\":\"9.9.9-fixture\",\"starts\":[1,2,3")]
    public void Read_FileThatIsNotTheBreakerShape_IsAnEmptyListAndNeverOpen(string text)
    {
        File.WriteAllText(FilePath, text);

        var file = BreakerStore.Read(FilePath);

        Assert.Empty(file.Starts);
        Assert.False(file.Open);
    }

    [Fact]
    public void Read_MissingFile_IsAnEmptyListAndNeverOpen()
    {
        var file = BreakerStore.Read(FilePath);

        Assert.Empty(file.Starts);
        Assert.False(file.Open);
    }

    [Fact]
    public async Task Begin_NotJsonFile_StartsAnEmptyListAndWritesThisStartTime()
    {
        File.WriteAllText(FilePath, "garbage");
        var clock = new ManualTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));

        var decision = await BreakerStore.BeginAsync(_paths, clock, Version, force: false, TestContext.Current.CancellationToken);

        Assert.False(decision.Refused);
        using var written = JsonDocument.Parse(File.ReadAllText(FilePath));
        Assert.Equal(Version, written.RootElement.GetProperty("version").GetString());
        Assert.Equal([1_800_000_000_000L], written.RootElement.GetProperty("starts").EnumerateArray().Select(item => item.GetInt64()));
        Assert.False(written.RootElement.GetProperty("open").GetBoolean());
    }

    [Fact]
    public async Task Begin_TwoStartsAtTheSameTime_LeaveCompleteJsonAtEveryReadAndBothTimes()
    {
        var clock = new ManualTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));
        using var stop = new CancellationTokenSource();
        var torn = 0;
        var reader = Task.Run(
            () =>
            {
                while (!stop.IsCancellationRequested)
                {
                    string text;
                    try
                    {
                        text = SharedFile.ReadAllText(FilePath);
                    }
                    catch (FileNotFoundException)
                    {
                        continue;
                    }
                    try
                    {
                        using var _ = JsonDocument.Parse(text);
                    }
                    catch (JsonException)
                    {
                        Interlocked.Increment(ref torn);
                    }
                }
            },
            TestContext.Current.CancellationToken
        );

        var both = await Task.WhenAll(
            Task.Run(async () => await BreakerStore.BeginAsync(_paths, clock, Version, false, TestContext.Current.CancellationToken), TestContext.Current.CancellationToken),
            Task.Run(async () => await BreakerStore.BeginAsync(_paths, clock, Version, false, TestContext.Current.CancellationToken), TestContext.Current.CancellationToken)
        );
        await stop.CancelAsync();
        await reader;

        Assert.All(both, decision => Assert.False(decision.Refused));
        Assert.Equal(0, Volatile.Read(ref torn));
        using var written = JsonDocument.Parse(File.ReadAllText(FilePath));
        Assert.Equal(2, written.RootElement.GetProperty("starts").GetArrayLength());
        Assert.All(written.RootElement.GetProperty("starts").EnumerateArray(), item => Assert.Equal(1_800_000_000_000L, item.GetInt64()));
    }

    [Fact]
    public async Task Begin_FileWithThreeRecentStarts_RefusesLatchesAndAddsNoTime()
    {
        var clock = new ManualTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));
        var now = clock.GetUtcNow().ToUnixTimeMilliseconds();
        File.WriteAllText(FilePath, $$"""{"version":"{{Version}}","starts":[{{now - 3000}},{{now - 2000}},{{now - 1000}}],"open":false}""");

        var decision = await BreakerStore.BeginAsync(_paths, clock, Version, force: false, TestContext.Current.CancellationToken);

        Assert.True(decision.Refused);
        using var written = JsonDocument.Parse(File.ReadAllText(FilePath));
        Assert.True(written.RootElement.GetProperty("open").GetBoolean());
        Assert.Equal(3, written.RootElement.GetProperty("starts").GetArrayLength());
    }

    [Fact]
    public async Task Forget_RemovesTheNamedStartFromTheFile()
    {
        var clock = new ManualTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));
        var now = clock.GetUtcNow().ToUnixTimeMilliseconds();
        File.WriteAllText(FilePath, $$"""{"version":"{{Version}}","starts":[{{now - 1000}},{{now}}],"open":false}""");

        var file = await BreakerStore.ForgetAsync(_paths, now, TestContext.Current.CancellationToken);

        Assert.Equal([now - 1000], file.Starts);
        Assert.Equal([now - 1000], BreakerStore.Read(FilePath).Starts);
    }

    [Fact]
    public async Task Clear_WritesAnEmptyClosedFileForTheRunningVersion()
    {
        File.WriteAllText(FilePath, """{"version":"0.0.1-old","starts":[1,2,3],"open":true}""");

        await BreakerStore.ClearAsync(_paths, Version, TestContext.Current.CancellationToken);

        var file = BreakerStore.Read(FilePath);
        Assert.Equal(Version, file.Version);
        Assert.Empty(file.Starts);
        Assert.False(file.Open);
    }

    [Fact]
    public async Task Begin_ForceOnAnOpenFile_ClearsTheLatchAndWritesOneStart()
    {
        var clock = new ManualTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));
        File.WriteAllText(FilePath, $$"""{"version":"{{Version}}","starts":[1,2,3],"open":true}""");

        var decision = await BreakerStore.BeginAsync(_paths, clock, Version, force: true, TestContext.Current.CancellationToken);

        Assert.False(decision.Refused);
        var file = BreakerStore.Read(FilePath);
        Assert.False(file.Open);
        Assert.Equal([1_800_000_000_000L], file.Starts);
    }

    [Fact]
    public async Task Begin_WaitingOnTheInstallLock_RecordsTheTimeAtAcquisitionNotAtTheCall()
    {
        var calledAt = DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000);
        var clock = new ManualTimeProvider(calledAt);
        var acquired = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var holder = InstallLock
            .WithAsync(
                _paths.DaemonDir,
                async () =>
                {
                    acquired.SetResult();
                    await release.Task;
                    return 0;
                },
                new InstallLockOptions { FileName = "native-starts.lock" },
                TestContext.Current.CancellationToken
            )
            .AsTask();
        await acquired.Task;

        var pending = BreakerStore.BeginAsync(_paths, clock, Version, force: false, TestContext.Current.CancellationToken).AsTask();
        Assert.False(pending.IsCompleted);
        clock.Advance(TimeSpan.FromSeconds(30));
        var acquiredAt = clock.GetUtcNow().ToUnixTimeMilliseconds();
        release.SetResult();
        var decision = await pending;
        await holder;

        Assert.False(decision.Refused);
        Assert.Equal([acquiredAt], BreakerStore.Read(FilePath).Starts);
        Assert.NotEqual(calledAt.ToUnixTimeMilliseconds(), acquiredAt);
    }

    [Fact]
    public async Task Begin_TwoConcurrentStartsWithAClockThatAdvancesOnEveryRead_KeepBothTimesAndCompleteJson()
    {
        var clock = new TickingClock(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));

        var both = await Task.WhenAll(
            Task.Run(async () => await BreakerStore.BeginAsync(_paths, clock, Version, false, TestContext.Current.CancellationToken), TestContext.Current.CancellationToken),
            Task.Run(async () => await BreakerStore.BeginAsync(_paths, clock, Version, false, TestContext.Current.CancellationToken), TestContext.Current.CancellationToken)
        );

        Assert.All(both, decision => Assert.False(decision.Refused));
        using var written = JsonDocument.Parse(File.ReadAllText(FilePath));
        var starts = written.RootElement.GetProperty("starts").EnumerateArray().Select(item => item.GetInt64()).ToArray();
        Assert.Equal(2, starts.Length);
        Assert.Equal(2, starts.Distinct().Count());
        Assert.Equal(starts.Order(), starts);
        Assert.Equal(starts, both.Select(decision => decision.File.Starts[^1]).Order());
        Assert.False(written.RootElement.GetProperty("open").GetBoolean());
    }

    [Fact]
    public async Task Forget_AfterTheThirdStartLatched_ResetsOpenOnThePersistedFile()
    {
        var clock = new ManualTimeProvider(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));
        var now = clock.GetUtcNow().ToUnixTimeMilliseconds();
        File.WriteAllText(FilePath, $$"""{"version":"{{Version}}","starts":[{{now - 2000}},{{now - 1000}}],"open":false}""");
        var third = await BreakerStore.BeginAsync(_paths, clock, Version, force: false, TestContext.Current.CancellationToken);
        Assert.True(BreakerStore.Read(FilePath).Open);

        await BreakerStore.ForgetAsync(_paths, third.File.Starts[^1], TestContext.Current.CancellationToken);

        var persisted = BreakerStore.Read(FilePath);
        Assert.False(persisted.Open);
        Assert.Equal([now - 2000, now - 1000], persisted.Starts);
    }

    private sealed class TickingClock(DateTimeOffset start) : TimeProvider
    {
        private long _reads;

        public override DateTimeOffset GetUtcNow() => start.AddSeconds(Interlocked.Increment(ref _reads));
    }
}
