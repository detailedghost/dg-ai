using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.State;

public sealed class ShutdownReducerTests : IDisposable
{
    private const int MaxSteps = 32;
    private readonly RuntimeProbe _probe = new();

    public void Dispose() => _probe.Dispose();

    private sealed class Scripted(Func<IDaemonEffect, bool> handles, Func<IDaemonEffect, IDaemonMessage?> run)
        : IEffectInterpreter
    {
        public bool Handles(IDaemonEffect effect) => handles(effect);

        public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster) => run(effect);
    }

    [Fact]
    public async Task Shutdown_PidFileInterpreterThrowsInTheRuntime_StillReachesExitZero()
    {
        var exits = new List<ExitProcess>();
        var interpreters = new IEffectInterpreter[]
        {
            new Scripted(effect => effect is RemoveActiveDaemon, _ => new ShutdownStageDone(ShutdownStage.RemoveActiveDaemon)),
            new Scripted(effect => effect is RemoveOwnPidFile, _ => throw new IOException("read-only")),
            new Scripted(effect => effect is ExitProcess, effect => { exits.Add((ExitProcess)effect); return null; }),
        };
        var runtime = new DaemonRuntime(TestStates.Start(), RootReducer.Reduce, interpreters, _probe.Time, _probe.Logger);
        var run = runtime.RunAsync(CancellationToken.None);

        runtime.Post(new ShutdownRequested("SIGTERM"));
        runtime.Complete();
        await run.WaitAsync(TimeSpan.FromSeconds(15), TestContext.Current.CancellationToken);

        Assert.Equal([new ExitProcess(0)], exits);
    }

    [Fact]
    public void Shutdown_FirstRequest_LeavesTheRunningStateAndExitsOnlyAfterEveryStage()
    {
        var harness = new ReducerHarness(TestStates.Start());

        harness.Send(new ShutdownRequested("SIGTERM"));

        Assert.NotEqual(ShutdownStage.Exit, harness.State.Shutdown.Stage);
        Assert.DoesNotContain(harness.Effects, effect => effect is ExitProcess);
    }

    [Fact]
    public void Shutdown_StagesComplete_VisitsEachStageWithEffectsInListOrderAndExitsOnceAtTheLast()
    {
        var harness = new ReducerHarness(TestStates.Start());
        var expected = Enum.GetValues<ShutdownStage>()
            .Where(stage => ShutdownStages.EffectsFor(stage, harness.State).Count > 0)
            .ToList();
        var visited = new List<ShutdownStage>();

        harness.Send(new ShutdownRequested("SIGTERM"));
        for (var step = 0; step < MaxSteps && !harness.Effects.Any(effect => effect is ExitProcess); step++)
        {
            var stage = harness.State.Shutdown.Stage!.Value;
            visited.Add(stage);
            harness.Send(new ShutdownStageDone(stage));
        }

        Assert.Equal(
            [ShutdownStage.RemoveActiveDaemon, ShutdownStage.RemovePidFile, ShutdownStage.CloseStores, ShutdownStage.Exit],
            expected
        );
        Assert.Equal(expected.SkipLast(1).ToList(), visited);
        Assert.Equal(ShutdownStage.Exit, harness.State.Shutdown.Stage);
        Assert.Equal(
            new IDaemonEffect[]
            {
                new ForgetRun(),
                new RemoveActiveDaemon("instance-1"),
                new RemoveOwnPidFile("instance-1"),
                new CloseStores(),
                new ExitProcess(0),
            },
            harness.Effects.ToArray()
        );
    }

    [Fact]
    public void Shutdown_StageEnumOrder_IsTheDocumentedBunShutdownSequence()
    {
        Assert.Equal(
            [
                ShutdownStage.StopIdleController,
                ShutdownStage.StopJobs,
                ShutdownStage.StopServices,
                ShutdownStage.ClearTimers,
                ShutdownStage.CloseSessions,
                ShutdownStage.RemoveActiveDaemon,
                ShutdownStage.RemovePidFile,
                ShutdownStage.CloseStores,
                ShutdownStage.Exit,
            ],
            Enum.GetValues<ShutdownStage>().ToList()
        );
    }

    [Fact]
    public void Shutdown_RemoveOwnPidFileFails_StillAdvancesToTheNextStageAndReachesExit()
    {
        var harness = new ReducerHarness(TestStates.Start());
        harness.Send(new ShutdownRequested("SIGTERM"));
        harness.Send(new ShutdownStageDone(ShutdownStage.RemoveActiveDaemon));
        var removal = Assert.Single(harness.Effects.OfType<RemoveOwnPidFile>());

        harness.Send(new EffectFailed(removal, "disk gone"));
        Assert.Equal(ShutdownStage.CloseStores, harness.State.Shutdown.Stage);
        harness.Send(new EffectFailed(Assert.Single(harness.Effects.OfType<CloseStores>()), "store gone"));

        Assert.Equal(ShutdownStage.Exit, harness.State.Shutdown.Stage);
        Assert.Equal([new ExitProcess(0)], harness.Effects.OfType<ExitProcess>().ToList());
        Assert.IsType<ExitProcess>(harness.Effects[^1]);
    }

    [Fact]
    public void Shutdown_RemoveOwnPidFileFailsAfterTheStageMovedOn_ChangesNothing()
    {
        var harness = new ReducerHarness(TestStates.Start());
        harness.Send(new ShutdownRequested("SIGTERM"));
        harness.Send(new ShutdownStageDone(ShutdownStage.RemoveActiveDaemon));
        var removal = Assert.Single(harness.Effects.OfType<RemoveOwnPidFile>());
        harness.Send(new ShutdownStageDone(ShutdownStage.RemovePidFile));
        harness.Send(new ShutdownStageDone(ShutdownStage.CloseStores));
        var before = harness.Effects.Count;

        harness.Send(new EffectFailed(removal, "late"));

        Assert.Equal(before, harness.Effects.Count);
        Assert.Equal(ShutdownStage.Exit, harness.State.Shutdown.Stage);
    }

    [Fact]
    public void Shutdown_SecondRequest_StartsNoStageAgain()
    {
        var harness = new ReducerHarness(TestStates.Start());
        harness.Send(new ShutdownRequested("SIGTERM"));
        var stateAfterFirst = harness.State;
        var effectsAfterFirst = harness.Effects.Count;

        harness.Send(new ShutdownRequested("SIGINT"));

        Assert.True(StructuralComparer.AreEqual(stateAfterFirst, harness.State));
        Assert.Equal(effectsAfterFirst, harness.Effects.Count);
    }

    [Fact]
    public void Shutdown_SecondRequestMidList_DoesNotRepeatTheCurrentStageEffects()
    {
        var harness = new ReducerHarness(TestStates.Start());
        harness.Send(new ShutdownRequested("SIGTERM"));
        var current = harness.State.Shutdown.Stage!.Value;
        harness.Send(new ShutdownStageDone(current));
        var before = harness.Effects.Count;
        var stateBefore = harness.State;

        harness.Send(new ShutdownRequested("SIGTERM"));

        Assert.Equal(before, harness.Effects.Count);
        Assert.True(StructuralComparer.AreEqual(stateBefore, harness.State));
    }

    [Fact]
    public void Shutdown_StageDoneForAStageThatIsNotCurrent_IsIgnored()
    {
        var harness = new ReducerHarness(TestStates.Start());
        harness.Send(new ShutdownRequested("SIGTERM"));
        var stateBefore = harness.State;
        var before = harness.Effects.Count;

        harness.Send(new ShutdownStageDone(ShutdownStage.Exit));

        Assert.Equal(before, harness.Effects.Count);
        Assert.True(StructuralComparer.AreEqual(stateBefore, harness.State));
    }
}
