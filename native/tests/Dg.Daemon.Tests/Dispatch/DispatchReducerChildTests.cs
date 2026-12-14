using Dg.Daemon.Dispatch;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Dispatch;

public sealed class DispatchReducerChildTests
{
    private const string Key = "dispatch-0";
    private const int TimeoutMs = 300;

    private static readonly ResolvedLimits Limits = DispatchLimits.Resolve(null) with { TimeoutMs = TimeoutMs };

    private static DaemonState Running(ResolvedLimits? limits = null)
    {
        var running = new RunningInvocation(Key, 1, "s1", "id-1", 1, "tool", limits ?? Limits);
        var state = TestStates.Start();
        return state with { Dispatch = state.Dispatch with { Running = state.Dispatch.Running.SetItem(Key, running) } };
    }

    private static ReduceResult Reduce(DaemonState state, IDaemonMessage message) => DispatchReducer.Reduce(state, message, TestStates.Facts());

    private static RunningInvocation Of(ReduceResult result) => result.State.Dispatch.Running[Key];

    private static ChildOutput Output(int decoded, int? raw, ChildStream stream = ChildStream.Stdout) =>
        new(Key, stream, new byte[decoded]) { RawBytes = raw };

    private static DaemonState Fire(DaemonState state) => Reduce(state, new TimerFired(DispatchReducer.TimeoutPrefix + Key)).State;

    [Fact]
    public void Reduce_ChildWaited_CancelsTheTimeoutTimerAndMarksTheChildWaited()
    {
        var result = Reduce(Running(), new ChildWaited(Key));

        Assert.True(Of(result).Waited);
        Assert.Equal([new CancelTimer(DispatchReducer.TimeoutPrefix + Key)], result.Effects);
    }

    [Fact]
    public void Reduce_TimerFiredAfterChildWaited_ChangesNothingAndKillsNothing()
    {
        var waited = Reduce(Running(), new ChildWaited(Key)).State;

        var fired = Reduce(waited, new TimerFired(DispatchReducer.TimeoutPrefix + Key));

        Assert.Equal(waited, fired.State);
        Assert.Empty(fired.Effects);
    }

    [Theory]
    [InlineData(0, true, null)]
    [InlineData(7, false, "command exited with status 7")]
    public void Reduce_ChildExitedAfterAWaitedTimerFire_RecordsTheExitStatusNeverTheTimeoutText(int status, bool ok, string? reason)
    {
        var state = Fire(Reduce(Running(), new ChildWaited(Key)).State);

        var exited = Reduce(state, new ChildExited(Key, status));

        Assert.Equal(ok, Of(exited).ExitOk);
        Assert.Equal(reason, Of(exited).FailureReason);
        Assert.Equal(KillReason.None, Of(exited).KilledFor);
    }

    [Fact]
    public void Reduce_TimerFiredBeforeAnyChildWaited_KillsTheChildAndExitRecordsTheTimeoutText()
    {
        var fired = Reduce(Running(), new TimerFired(DispatchReducer.TimeoutPrefix + Key));

        var kill = Assert.IsType<KillChild>(Assert.Single(fired.Effects));
        Assert.Equal(Key, kill.Key);
        Assert.Equal(DispatchLimits.KillGraceMs, kill.GraceMs);
        var exited = Reduce(fired.State, new ChildExited(Key, 143));
        Assert.Equal($"command timed out after {TimeoutMs}ms and was killed", Of(exited).FailureReason);
        Assert.False(Of(exited).ExitOk);
    }

    [Fact]
    public void Reduce_OutputWhoseDecodedTextIsLongerThanTheCapButWhoseRawBytesAreNot_DoesNotCap()
    {
        var result = Reduce(Running(), Output(300_000, 100_000));

        Assert.False(Of(result).Capped);
        Assert.Equal(100_000, Of(result).TotalBytes);
        Assert.DoesNotContain(result.Effects, effect => effect is KillChild);
        Assert.Equal([new AckChildOutput(Key)], result.Effects);
    }

    [Fact]
    public void Reduce_OutputWhoseRawBytesExceedTheCap_KillsAndExitRecordsTheOutputCapText()
    {
        var capped = Reduce(Running(), Output(300_000, 300_000));

        Assert.True(Of(capped).Capped);
        Assert.Contains(capped.Effects, effect => effect is KillChild { Key: Key });
        var exited = Reduce(capped.State, new ChildExited(Key, 143));
        var cap = DispatchLimits.MaxOutputBytes;
        Assert.Equal($"combined output truncated at {cap} bytes; command killed", Of(exited).FailureReason);
        Assert.EndsWith($"\n[...output truncated at {cap} bytes (combined stdout+stderr)]", Of(exited).Stdout, StringComparison.Ordinal);
        var update = Assert.Single(exited.Effects.OfType<UpdateCommandInvocationResult>());
        Assert.True(update.Truncated);
    }

    [Fact]
    public void Reduce_StdoutAndStderr_ShareOneRawTotalAndTheCrossingChunkIsCounted()
    {
        var cap = DispatchLimits.MaxOutputBytes;
        var first = Reduce(Running(), Output(10, cap / 2));
        var second = Reduce(first.State, Output(10, cap / 2, ChildStream.Stderr));
        Assert.False(Of(second).Capped);
        Assert.Equal(cap, Of(second).TotalBytes);

        var third = Reduce(second.State, Output(1, 1));

        Assert.True(Of(third).Capped);
        Assert.Equal(cap + 1, Of(third).TotalBytes);
        Assert.Contains(third.Effects, effect => effect is KillChild);
    }

    [Fact]
    public void Reduce_OutputThatLandsExactlyOnTheCap_DoesNotCap()
    {
        var result = Reduce(Running(), Output(5, DispatchLimits.MaxOutputBytes));

        Assert.False(Of(result).Capped);
    }

    [Fact]
    public void Reduce_EveryChildOutput_IsAckedExactlyOnce()
    {
        var capped = Reduce(Running(), Output(5, DispatchLimits.MaxOutputBytes + 1));
        var after = Reduce(capped.State, Output(5, 5));

        Assert.Single(capped.Effects.OfType<AckChildOutput>());
        Assert.Single(after.Effects.OfType<AckChildOutput>());
    }
}
