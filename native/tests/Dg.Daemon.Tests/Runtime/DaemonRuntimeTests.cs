namespace Dg.Daemon.Tests.Runtime;

public sealed class DaemonRuntimeTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);
    private readonly RuntimeProbe _probe = new();

    public void Dispose() => _probe.Dispose();

    private DaemonRuntime Make(Reducer? reduce = null, params IEffectInterpreter[] extra) =>
        new(
            TestStates.Start(port: 100),
            reduce ?? _probe.Reduce,
            [new ProbeInterpreter(_probe), .. extra],
            _probe.Time,
            _probe.Logger
        );

    private static async Task<int> CompleteAsync(DaemonRuntime runtime, params IDaemonMessage[] messages)
    {
        var run = runtime.RunAsync(CancellationToken.None);
        foreach (var message in messages)
            runtime.Post(message);
        runtime.Complete();
        await run.WaitAsync(Limit);
        return runtime.State.Identity.Port;
    }

    [Fact]
    public async Task Run_EffectsOfOneMessage_RunInEmissionOrder()
    {
        var runtime = Make();

        await CompleteAsync(runtime, new Step("plain"));

        Assert.Equal(["reduce:plain", "effect:plain"], _probe.Seen);
    }

    [Fact]
    public async Task Run_SynchronousEffectResult_IsReducedBeforeTheRestOfTheEffectsAndTheNextMessage()
    {
        var runtime = Make();

        await CompleteAsync(runtime, new Step("parent"), new Step("next"));

        Assert.Equal(
            [
                "reduce:parent", "effect:a", "effect:sync", "reduce:sync", "effect:result:sync", "effect:b",
                "reduce:next", "effect:next",
            ],
            _probe.Seen
        );
    }

    [Fact]
    public async Task Run_RaisedMessage_IsReducedInsideTheTurnBeforeTheNextParentEffect()
    {
        var runtime = Make();

        await CompleteAsync(runtime, new Step("raiser"), new Step("after"));

        Assert.Equal(
            ["reduce:raiser", "effect:a", "reduce:child", "effect:c", "effect:b", "reduce:after", "effect:after"],
            _probe.Seen
        );
    }

    [Fact]
    public async Task Run_EachReducedMessage_ReplacesTheState()
    {
        var runtime = Make();

        var port = await CompleteAsync(runtime, new Step("one"), new Step("two"), new Step("three"));

        Assert.Equal(103, port);
    }

    [Fact]
    public async Task Run_ReducerThrows_LogsOneLineWithTheMessageTypeKeepsStateAndHandlesTheNextMessage()
    {
        var runtime = Make();

        var port = await CompleteAsync(runtime, new Boom("x"), new Step("after"));

        var log = _probe.LogText();
        Assert.Equal(1, log.Split('\n').Count(line => line.Contains(nameof(Boom), StringComparison.Ordinal)));
        Assert.Equal(101, port);
        Assert.Contains("effect:after", _probe.Seen);
        Assert.DoesNotContain(_probe.Seen, entry => entry.StartsWith("effect:x", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Run_ReducerThrows_LeavesTheStateStructurallyEqualToBefore()
    {
        var runtime = Make();
        var before = runtime.State;

        await CompleteAsync(runtime, new Boom("x"));

        Assert.True(StructuralComparer.AreEqual(before, runtime.State));
    }

    [Fact]
    public async Task Run_RaiseChainDeeperThanSixtyFour_IsCutWithOneTurnDepthLogLine()
    {
        ReduceResult Chain(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
            new(state, [new Raise(new Step("again"))]);
        var runtime = Make(Chain);

        await CompleteAsync(runtime, new Step("go"));

        var lines = _probe.LogText().Split('\n').Count(line => line.Contains("turn depth exceeded", StringComparison.Ordinal));
        Assert.Equal(1, lines);
    }

    [Fact]
    public async Task Run_InterpreterThrows_PostsAFailureMessageAndKeepsRunning()
    {
        var failures = new List<IDaemonMessage>();
        ReduceResult Track(DaemonState state, IDaemonMessage message, MessageFacts facts)
        {
            if (message is EffectFailed)
            {
                failures.Add(message);
                return new ReduceResult(state, []);
            }
            return message is Step { Name: "t" }
                ? new ReduceResult(state, [new Fail()])
                : _probe.Reduce(state, message, facts);
        }
        var runtime = Make(Track, new ThrowingInterpreter());

        await CompleteAsync(runtime, new Step("t"), new Step("after"));

        Assert.Single(failures);
        Assert.Contains("effect:after", _probe.Seen);
    }

    private sealed record Fail : IDaemonEffect;

    private sealed class ThrowingInterpreter : IEffectInterpreter
    {
        public bool Handles(IDaemonEffect effect) => effect is Fail;

        public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster) =>
            throw new InvalidOperationException("interpreter failed");
    }
}
