using Dg.Core.Abstractions;
using Dg.Core.Daemon;
using Dg.Daemon.Tests.Host;
using Dg.Daemon.Errors;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Serve;

public sealed class BreakerServeTests
{
    private static readonly TimeSpan Minute = TimeSpan.FromMinutes(1);

    private static int Occurrences(string text) => text.Split(BreakerRig.Line).Length - 1;

    [Fact]
    public async Task Serve_ThreeStartsThatDieAtTheBindInsideTenMinutes_RefuseTheFourthWithTheBreakerLine()
    {
        using var rig = new BreakerRig();
        var firstThree = new List<long>();
        for (var attempt = 0; attempt < 3; attempt++)
        {
            firstThree.Add(rig.Clock.NowMs);
            var failed = await rig.BindFailureAsync();
            Assert.Equal(2, failed.Exit);
            Assert.DoesNotContain(BreakerRig.Line, failed.Stderr, StringComparison.Ordinal);
            rig.Clock.Advance(Minute);
        }

        var fourth = await rig.BindFailureAsync();

        Assert.Equal(ExitCodes.NotNative, fourth.Exit);
        Assert.Equal(BreakerRig.Line + "\n", fourth.Stderr);
        var (starts, open) = rig.Read();
        Assert.True(open);
        Assert.Equal(firstThree, starts);
    }

    [Fact]
    public async Task Serve_OpenBreakerElevenMinutesLater_StillRefusesAndPrintsTheLineOncePerRefusedStart()
    {
        using var rig = new BreakerRig();
        rig.Seed(open: true, rig.Clock.NowMs - 30 * 60_000, rig.Clock.NowMs - 29 * 60_000, rig.Clock.NowMs - 28 * 60_000);
        rig.Clock.Advance(11 * Minute);

        var first = await rig.BindFailureAsync();
        var second = await rig.BindFailureAsync();

        Assert.Equal(ExitCodes.NotNative, first.Exit);
        Assert.Equal(BreakerRig.Line + "\n", first.Stderr);
        Assert.Equal(ExitCodes.NotNative, second.Exit);
        Assert.Equal(BreakerRig.Line + "\n", second.Stderr);
        Assert.Equal(3, rig.Read().Starts.Length);
    }

    [Fact]
    public async Task Serve_FailedStartsAtZeroFiveAndElevenMinutes_DoNotOpenTheBreaker()
    {
        using var rig = new BreakerRig();
        foreach (var gap in new[] { 0, 5, 6 })
        {
            rig.Clock.Advance(gap * Minute);
            var failed = await rig.BindFailureAsync();
            Assert.Equal(2, failed.Exit);
            Assert.DoesNotContain(BreakerRig.Line, failed.Stderr, StringComparison.Ordinal);
        }

        Assert.False(rig.Read().Open);
    }

    [Fact]
    public async Task Serve_OneShotThatExits78ThreeTimes_DoesNotOpenTheBreakerAndLeavesNoStartTime()
    {
        using var rig = new BreakerRig();
        var runner = FakeCoreRunner.Exiting(78);
        for (var attempt = 0; attempt < 4; attempt++)
        {
            var run = await rig.RunToExitAsync(new InMemoryHttpHost(), runner);

            Assert.NotEqual(ExitCodes.NotNative, run.Exit);
            Assert.DoesNotContain(BreakerRig.Line, run.Stderr, StringComparison.Ordinal);
            rig.Clock.Advance(Minute);
        }

        Assert.Equal(4, runner.Calls.Count);
        var (starts, open) = rig.Read();
        Assert.Empty(starts);
        Assert.False(open);
    }

    [Fact]
    public async Task Serve_StartThatReachesThePidWrite_ClearsTheCountAndTheLatch()
    {
        using var rig = new BreakerRig();
        rig.Seed(open: false, rig.Clock.NowMs - 2 * 60_000, rig.Clock.NowMs - 60_000);

        var run = await rig.RunUntilReadyThenStopAsync();

        Assert.Equal(0, run.Exit);
        var (starts, open) = rig.Read();
        Assert.Empty(starts);
        Assert.False(open);
    }

    [Fact]
    public async Task Serve_DaemonStoppedFiveSecondsAfterReady_AddsNoStartTime()
    {
        using var rig = new BreakerRig();

        var run = await rig.RunUntilReadyThenStopAsync(() => rig.Clock.Advance(TimeSpan.FromSeconds(5)));

        Assert.Equal(0, run.Exit);
        Assert.Empty(rig.Read().Starts);
    }

    [Fact]
    public async Task Serve_ForcedStartOnAnOpenBreaker_RunsNativeAndClearsTheLatchAtThePidWrite()
    {
        using var rig = new BreakerRig();
        rig.Env["DG_DAEMON_NATIVE"] = "1";
        rig.Seed(open: true, rig.Clock.NowMs - 3000, rig.Clock.NowMs - 2000, rig.Clock.NowMs - 1000);

        var run = await rig.RunUntilReadyThenStopAsync();

        Assert.Equal(0, run.Exit);
        Assert.DoesNotContain(BreakerRig.Line, run.Stderr, StringComparison.Ordinal);
        var (starts, open) = rig.Read();
        Assert.Empty(starts);
        Assert.False(open);
    }

    [Fact]
    public async Task Serve_ForcedStartOnAnOpenBreakerThatFailsAtTheBind_LeavesOneStartTimeAndClosesTheLatch()
    {
        using var rig = new BreakerRig();
        rig.Env["DG_DAEMON_NATIVE"] = "1";
        rig.Seed(open: true, rig.Clock.NowMs - 3000, rig.Clock.NowMs - 2000, rig.Clock.NowMs - 1000);
        var forcedAt = rig.Clock.NowMs;

        var run = await rig.BindFailureAsync();

        Assert.Equal(2, run.Exit);
        var (starts, open) = rig.Read();
        Assert.Equal([forcedAt], starts);
        Assert.False(open);
    }

    [Fact]
    public async Task Serve_StartThatBreakerRefuses_AddsNoTimeAndPrintsTheLineOnce()
    {
        using var rig = new BreakerRig();
        var seeded = new[] { rig.Clock.NowMs - 3000, rig.Clock.NowMs - 2000, rig.Clock.NowMs - 1000 };
        rig.Seed(open: false, seeded);

        var run = await rig.BindFailureAsync();

        Assert.Equal(1, Occurrences(run.Stderr));
        Assert.Equal(ExitCodes.NotNative, run.Exit);
        Assert.Equal(seeded, rig.Read().Starts);
    }

    [Fact]
    public async Task Serve_BreakerNotJson_ReadsAsAnEmptyListAndCountsThisStart()
    {
        using var rig = new BreakerRig();
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        File.WriteAllText(rig.BreakerPath, "this is not json");
        var at = rig.Clock.NowMs;

        var run = await rig.BindFailureAsync();

        Assert.Equal(2, run.Exit);
        Assert.Equal([at], rig.Read().Starts);
    }

    [Fact]
    public async Task Serve_StartTimesInTheFuture_AreDroppedWhenThisStartIsCounted()
    {
        using var rig = new BreakerRig();
        rig.Seed(open: false, rig.Clock.NowMs + 60_000, rig.Clock.NowMs + 120_000, rig.Clock.NowMs + 180_000);
        var at = rig.Clock.NowMs;

        var run = await rig.BindFailureAsync();

        Assert.Equal(2, run.Exit);
        Assert.Equal([at], rig.Read().Starts);
        Assert.False(rig.Read().Open);
    }

    [Fact]
    public async Task Serve_DeferralToALiveRival_AddsNoStartTime()
    {
        using var rival = new StubHealthz("rival-instance");
        using var rig = new BreakerRig();
        rig.Env["DG_PORT"] = rival.Port.ToString(System.Globalization.CultureInfo.InvariantCulture);
        var seeded = new DaemonHandle(Environment.ProcessId, rival.Port, "rival-instance", new DaemonVersions("9.9.9", 1));
        PidFile.Write(rig.Paths.PidPath, seeded);
        var host = new InMemoryHttpHost();
        host.Taking(rival.Port);

        var run = await rig.RunToExitAsync(host);

        Assert.Equal(0, run.Exit);
        Assert.Empty(rig.Read().Starts);
    }

    [Fact]
    public async Task Serve_UnknownTimeZone_ReturnsNotNativeAndAddsNoStartTime()
    {
        using var rig = new BreakerRig();
        rig.Env["TZ"] = "Nowhere/Not_A_Zone";

        var run = await rig.BindFailureAsync();

        Assert.Equal(ExitCodes.NotNative, run.Exit);
        Assert.Empty(rig.Read().Starts);
        Assert.DoesNotContain(BreakerRig.Line, run.Stderr, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Serve_VersionInTheFileDiffersFromTheRunningVersion_ClearsTheOpenLatch()
    {
        using var rig = new BreakerRig();
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        File.WriteAllText(rig.BreakerPath, """{"version":"0.0.1-old","starts":[1,2,3],"open":true}""");

        var run = await rig.RunUntilReadyThenStopAsync();

        Assert.Equal(0, run.Exit);
        Assert.DoesNotContain(BreakerRig.Line, run.Stderr, StringComparison.Ordinal);
        var (starts, open) = rig.Read();
        Assert.Empty(starts);
        Assert.False(open);
    }

    [Fact]
    public async Task Serve_ForcedStartOnAnOpenBreakerWhoseOneShotFails_LeavesNoStartTimeAndTheNextUnforcedRunIsNotRefused()
    {
        using var rig = new BreakerRig();
        rig.Seed(open: true, rig.Clock.NowMs - 3000, rig.Clock.NowMs - 2000, rig.Clock.NowMs - 1000);
        rig.Env["DG_DAEMON_NATIVE"] = "1";

        var forced = await rig.RunToExitAsync(new InMemoryHttpHost(), FakeCoreRunner.Exiting(78));

        Assert.NotEqual(ExitCodes.NotNative, forced.Exit);
        Assert.DoesNotContain(BreakerRig.Line, forced.Stderr, StringComparison.Ordinal);
        var (starts, open) = rig.Read();
        Assert.False(open);
        Assert.Empty(starts);

        rig.Env.Remove("DG_DAEMON_NATIVE");
        var next = await rig.RunToExitAsync(new InMemoryHttpHost(), FakeCoreRunner.Exiting(78));

        Assert.NotEqual(ExitCodes.NotNative, next.Exit);
        Assert.DoesNotContain(BreakerRig.Line, next.Stderr, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Serve_ThreeBindFailuresAtMinutesZeroOneAndTwo_RefuseTheStartAtMinuteThirteenWithTheBreakerLine()
    {
        using var rig = new BreakerRig();
        foreach (var gap in new[] { 0, 1, 1 })
        {
            rig.Clock.Advance(gap * Minute);
            var failed = await rig.BindFailureAsync();
            Assert.Equal(2, failed.Exit);
        }
        Assert.True(rig.Read().Open);
        var recorded = rig.Read().Starts;
        rig.Clock.Advance(11 * Minute);

        var late = await rig.BindFailureAsync();

        Assert.Equal(ExitCodes.NotNative, late.Exit);
        Assert.Equal(BreakerRig.Line + "\n", late.Stderr);
        Assert.Equal(recorded, rig.Read().Starts);
    }

    [Fact]
    public async Task Serve_ThirdStartThatDefersToALiveRival_LeavesTheLatchClosedAndAddsNoStartTime()
    {
        using var rival = new StubHealthz("rival-instance");
        using var rig = new BreakerRig();
        rig.Env["DG_PORT"] = rival.Port.ToString(System.Globalization.CultureInfo.InvariantCulture);
        var seeded = new[] { rig.Clock.NowMs - 2000, rig.Clock.NowMs - 1000 };
        rig.Seed(open: false, seeded);
        PidFile.Write(rig.Paths.PidPath, new DaemonHandle(Environment.ProcessId, rival.Port, "rival-instance", new DaemonVersions("9.9.9", 1)));
        var host = new InMemoryHttpHost();
        host.Taking(rival.Port);

        var run = await rig.RunToExitAsync(host);

        Assert.Equal(0, run.Exit);
        var (starts, open) = rig.Read();
        Assert.False(open);
        Assert.Equal(seeded, starts);
    }

    [Fact]
    public async Task Serve_PrestartThatThrowsAfterTheStartWasCounted_ForgetsThatStartTime()
    {
        using var rig = new BreakerRig();
        var seeded = new[] { rig.Clock.NowMs - 1000 };
        rig.Seed(open: false, seeded);

        var run = await rig.RunToExitAsync(new InMemoryHttpHost(), FakeCoreRunner.Exiting(0));

        Assert.Equal(DaemonExitCodes.GeneralFailure, run.Exit);
        Assert.StartsWith("dg daemon: ", run.Stderr, StringComparison.Ordinal);
        var (starts, open) = rig.Read();
        Assert.False(open);
        Assert.Equal(seeded, starts);
    }

    [Fact]
    public async Task Serve_ThirdStartWhoseOneShotFails_LeavesTheLatchClosedAndTheTwoEarlierStarts()
    {
        using var rig = new BreakerRig();
        var seeded = new[] { rig.Clock.NowMs - 2000, rig.Clock.NowMs - 1000 };
        rig.Seed(open: false, seeded);

        var run = await rig.RunToExitAsync(new InMemoryHttpHost(), FakeCoreRunner.Exiting(78));

        Assert.NotEqual(ExitCodes.NotNative, run.Exit);
        var (starts, open) = rig.Read();
        Assert.False(open);
        Assert.Equal(seeded, starts);
    }

    [Fact]
    public async Task Serve_ThirdStartWhoseOneShotLeavesNoStamp_ReportsTheFailureAndAddsNoTime()
    {
        using var rig = new BreakerRig();
        var seeded = new[] { rig.Clock.NowMs - 2000, rig.Clock.NowMs - 1000 };
        rig.Seed(open: false, seeded);

        var run = await rig.RunToExitAsync(new InMemoryHttpHost(), FakeCoreRunner.Exiting(0));

        Assert.NotEqual(0, run.Exit);
        Assert.NotEqual(ExitCodes.NotNative, run.Exit);
        Assert.StartsWith("dg daemon: ", run.Stderr, StringComparison.Ordinal);
        var (starts, open) = rig.Read();
        Assert.False(open);
        Assert.Equal(seeded, starts);
    }

    [Fact]
    public async Task Serve_BreakerRefusalWithNoFile_NeverCreatesTheDaemonDirectoryBeforeTheOneShot()
    {
        using var rig = new BreakerRig();

        var run = await rig.RunToExitAsync(new InMemoryHttpHost(), FakeCoreRunner.Exiting(78));

        Assert.NotEqual(ExitCodes.NotNative, run.Exit);
        Assert.False(Directory.Exists(rig.Paths.DaemonDir));
        Assert.False(File.Exists(rig.BreakerPath));
    }

    [Fact]
    public async Task Serve_NoBreakerFile_WritesNoBreakerFileBeforeTheOneShotRuns()
    {
        using var rig = new BreakerRig();
        bool? existedAtOneShot = null;
        var runner = new FakeCoreRunner(_ =>
        {
            existedAtOneShot = File.Exists(rig.BreakerPath);
            return 78;
        });

        await rig.RunToExitAsync(new InMemoryHttpHost(), runner);

        Assert.Equal(false, existedAtOneShot);
    }
}
