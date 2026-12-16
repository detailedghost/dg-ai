using Dg.Daemon.Dispatch;

namespace Dg.Daemon.Tests.Dispatch;

public sealed class DispatchLimitsTests
{
    [Fact]
    public void Limits_HoldTheBunDispatchConstants()
    {
        Assert.Equal(30_000, DispatchLimits.MaxTimeoutMs);
        Assert.Equal(262_144, DispatchLimits.MaxOutputBytes);
        Assert.Equal(500, DispatchLimits.KillGraceMs);
        Assert.Equal(8, DispatchLimits.MaxConcurrentDaemonWide);
        Assert.Equal("__scheduler__", DispatchLimits.SchedulerSessionId);
    }
}
