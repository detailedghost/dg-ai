using Dg.Daemon.Services;
using Dg.Daemon.Tests.Jobs;

namespace Dg.Daemon.Tests.Services;

public sealed class ServiceBackoffTests
{
    [Fact]
    public void Constants_HoldTheBunSupervisorValues()
    {
        Assert.Equal(1_000, Supervisor.BackoffBaseMs);
        Assert.Equal(60_000, Supervisor.BackoffMaxMs);
        Assert.Equal(60_000, Supervisor.StableRunMs);
        Assert.Equal(30_000, Supervisor.LogCheckMs);
        Assert.Equal(5_000_000, Supervisor.MaxLogBytes);
        Assert.Equal(500, Supervisor.StdoutDrainGraceMs);
    }

    public static TheoryData<string> BackoffRows => JobFixtures.Names("backoff", "backoff");

    [Theory]
    [MemberData(nameof(BackoffRows))]
    public void ExponentialBackoffMs_FixtureRow_GivesTheBunDelay(string rowName)
    {
        var row = JobFixtures.Row("backoff", rowName);

        Assert.Equal(row.Long("expect"), Supervisor.ExponentialBackoffMs((int)row.Long("failures")));
    }

    [Theory]
    [InlineData(0, 4)]
    [InlineData(59_999, 4)]
    [InlineData(60_000, 1)]
    [InlineData(600_000, 1)]
    public void NextFailureCount_ResetsToOneAfterAStableRun(long ranMs, int expected)
    {
        Assert.Equal(expected, Supervisor.NextFailureCount(failures: 3, ranMs));
    }
}
