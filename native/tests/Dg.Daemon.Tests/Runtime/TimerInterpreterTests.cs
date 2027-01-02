namespace Dg.Daemon.Tests.Runtime;

public sealed class TimerInterpreterTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);
    private static readonly TimeSpan Due = TimeSpan.FromMilliseconds(5000);
    private readonly RuntimeProbe _probe = new();

    public void Dispose() => _probe.Dispose();

    private ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts)
    {
        _probe.Note($"msg:{message.GetType().Name}");
        return message switch
        {
            Step { Name: "arm" } => new ReduceResult(state, [new StartTimer("rival", Due), new Mark("armed")]),
            Step { Name: "disarm" } => new ReduceResult(state, [new CancelTimer("rival")]),
            TimerFired fired => new ReduceResult(state, [new Mark($"fired:{fired.Key}")]),
            _ => new ReduceResult(state, []),
        };
    }

    private DaemonRuntime Start(out Task run)
    {
        var runtime = new DaemonRuntime(
            TestStates.Start(),
            Reduce,
            [new TimerInterpreter(_probe.Time), new ProbeInterpreter(_probe)],
            _probe.Time,
            _probe.Logger
        );
        run = runtime.RunAsync(CancellationToken.None);
        return runtime;
    }

    private async Task SettleAsync() => await Task.Delay(100);

    [Fact]
    public async Task StartTimer_BeforeDue_DoesNotFireAndAtDueFiresOnce()
    {
        var runtime = Start(out var run);

        runtime.Post(new Step("arm"));
        await SettleAsync();
        _probe.Time.Advance(Due - TimeSpan.FromMilliseconds(1));
        await SettleAsync();
        var early = _probe.Seen.Count(entry => entry == "msg:TimerFired");
        _probe.Time.Advance(TimeSpan.FromMilliseconds(1));
        await SettleAsync();
        _probe.Time.Advance(Due * 3);
        await SettleAsync();
        runtime.Complete();
        await run.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(0, early);
        Assert.Equal(1, _probe.Seen.Count(entry => entry == "msg:TimerFired"));
        Assert.Contains("effect:fired:rival", _probe.Seen);
    }

    [Fact]
    public async Task CancelTimer_BeforeDue_StopsTheTimerFiring()
    {
        var runtime = Start(out var run);

        runtime.Post(new Step("arm"));
        await SettleAsync();
        runtime.Post(new Step("disarm"));
        await SettleAsync();
        _probe.Time.Advance(Due * 2);
        await SettleAsync();
        runtime.Complete();
        await run.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.DoesNotContain("msg:TimerFired", _probe.Seen);
    }

    private async Task WaitForFiredAsync(int count)
    {
        using var deadline = new CancellationTokenSource(Limit);
        while (_probe.Seen.Count(entry => entry == "msg:TimerFired") < count)
            await Task.Delay(5, deadline.Token);
    }

    [Fact]
    public async Task StartTimer_SameKeyAgain_ReplacesTheEarlierTimerAndFiresOnceAtTheLaterDue()
    {
        var runtime = Start(out var run);

        runtime.Post(new Step("arm"));
        await WaitForSeenAsync("effect:armed");
        _probe.Time.Advance(Due - TimeSpan.FromMilliseconds(1));
        runtime.Post(new Step("arm"));
        await WaitForSeenCountAsync("effect:armed", 2);
        _probe.Time.Advance(TimeSpan.FromMilliseconds(1));
        var afterFirstDue = _probe.Seen.Count(entry => entry == "msg:TimerFired");
        _probe.Time.Advance(Due);
        await WaitForFiredAsync(1);
        runtime.Complete();
        await run.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(0, afterFirstDue);
        Assert.Equal(1, _probe.Seen.Count(entry => entry == "msg:TimerFired"));
    }

    private sealed class CapturePoster : IMessagePoster
    {
        private readonly List<IDaemonMessage> _posted = [];

        public IReadOnlyList<IDaemonMessage> Posted
        {
            get
            {
                lock (_posted)
                    return [.. _posted];
            }
        }

        public void Post(IDaemonMessage message)
        {
            lock (_posted)
                _posted.Add(message);
        }
    }

    private sealed class CapturingTime : TimeProvider
    {
        public List<CapturedTimer> Timers { get; } = [];

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            var timer = new CapturedTimer(callback, state);
            Timers.Add(timer);
            return timer;
        }
    }

    private sealed class CapturedTimer(TimerCallback callback, object? state) : ITimer
    {
        public bool Disposed { get; private set; }

        public void RunCallback() => callback(state);

        public bool Change(TimeSpan dueTime, TimeSpan period) => true;

        public void Dispose() => Disposed = true;

        public ValueTask DisposeAsync()
        {
            Dispose();
            return ValueTask.CompletedTask;
        }
    }

    [Fact]
    public void CancelTimer_AfterArm_PostsNoTimerFiredWhenTheClockPassesTheDue()
    {
        var poster = new CapturePoster();
        using var interpreter = new TimerInterpreter(_probe.Time);

        interpreter.Run(new StartTimer("rival", Due), poster);
        interpreter.Run(new CancelTimer("rival"), poster);
        _probe.Time.Advance(Due * 2);

        Assert.Empty(poster.Posted);
    }

    [Fact]
    public void CancelTimer_WhileTheTimerCallbackIsAlreadyRunning_PostsNoTimerFired()
    {
        var clock = new CapturingTime();
        var poster = new CapturePoster();
        using var interpreter = new TimerInterpreter(clock);
        interpreter.Run(new StartTimer("rival", Due), poster);

        interpreter.Run(new CancelTimer("rival"), poster);
        clock.Timers[0].RunCallback();

        Assert.True(clock.Timers[0].Disposed);
        Assert.Empty(poster.Posted);
    }

    [Fact]
    public void StartTimer_SameKeyAgain_PostsNothingForTheFirstDueAndOneTimerFiredForTheSecond()
    {
        var poster = new CapturePoster();
        using var interpreter = new TimerInterpreter(_probe.Time);

        interpreter.Run(new StartTimer("rival", Due), poster);
        _probe.Time.Advance(Due - TimeSpan.FromMilliseconds(1));
        interpreter.Run(new StartTimer("rival", Due), poster);
        _probe.Time.Advance(TimeSpan.FromMilliseconds(1));
        var afterFirstDue = poster.Posted.Count;
        _probe.Time.Advance(Due);

        Assert.Equal(0, afterFirstDue);
        Assert.Equal([new TimerFired("rival")], poster.Posted);
    }

    [Fact]
    public void StartTimer_SameKeyAgain_ReplacedTimerCallbackAlreadyRunningPostsNothing()
    {
        var clock = new CapturingTime();
        var poster = new CapturePoster();
        using var interpreter = new TimerInterpreter(clock);

        interpreter.Run(new StartTimer("rival", Due), poster);
        interpreter.Run(new StartTimer("rival", Due * 2), poster);
        clock.Timers[0].RunCallback();
        var afterStale = poster.Posted.Count;
        clock.Timers[1].RunCallback();

        Assert.Equal(0, afterStale);
        Assert.Equal([new TimerFired("rival")], poster.Posted);
    }

    private async Task WaitForSeenAsync(string entry) => await WaitForSeenCountAsync(entry, 1);

    private async Task WaitForSeenCountAsync(string entry, int count)
    {
        using var deadline = new CancellationTokenSource(Limit);
        while (_probe.Seen.Count(seen => seen == entry) < count)
            await Task.Delay(5, deadline.Token);
    }
}
