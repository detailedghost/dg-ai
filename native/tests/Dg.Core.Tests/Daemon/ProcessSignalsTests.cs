using Dg.Core.Daemon;

namespace Dg.Core.Tests.Daemon;

public sealed class ProcessSignalsTests
{
    [Theory]
    [InlineData(2)]
    [InlineData(4242)]
    [InlineData(4194304)]
    public void IsSignalablePid_IntegerAboveOne_IsTrue(double pid)
    {
        Assert.True(ProcessSignals.IsSignalablePid(pid));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(-1)]
    [InlineData(-4242)]
    [InlineData(2.5)]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    public void IsSignalablePid_ZeroOneNegativeOrNonInteger_IsFalse(double pid)
    {
        Assert.False(ProcessSignals.IsSignalablePid(pid));
    }

    private sealed class ScriptedControl(SignalResult answer) : IProcessControl
    {
        public List<(int Pid, ProcessSignal Signal)> Sent { get; } = [];

        public SignalResult Send(int pid, ProcessSignal signal)
        {
            Sent.Add((pid, signal));
            return answer;
        }

        public void Taskkill(int pid, bool tree) => throw new InvalidOperationException("no taskkill expected");
    }

    [Theory]
    [InlineData(SignalResult.Delivered, true)]
    [InlineData(SignalResult.NotPermitted, true)]
    [InlineData(SignalResult.NoSuchProcess, false)]
    [InlineData(SignalResult.Failed, false)]
    public void IsAlive_ProbesWithSignalZeroAndCountsAPermissionRefusalAsAlive(SignalResult answer, bool expected)
    {
        var control = new ScriptedControl(answer);

        var alive = ProcessSignals.IsAlive(4242, control);

        Assert.Equal(expected, alive);
        Assert.Equal([(4242, ProcessSignal.Probe)], control.Sent);
    }

    [Fact]
    public void System_ProbeOfThisProcess_IsDeliveredOnPosix()
    {
        Assert.SkipUnless(!OperatingSystem.IsWindows(), "signal zero is POSIX");

        var result = SystemProcessControl.Instance.Send(Environment.ProcessId, ProcessSignal.Probe);

        Assert.Equal(SignalResult.Delivered, result);
    }
}
