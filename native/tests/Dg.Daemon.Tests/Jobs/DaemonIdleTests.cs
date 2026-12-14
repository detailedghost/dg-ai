using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class DaemonIdleTests
{
    public static TheoryData<string> Rows => JobFixtures.Names("idle", "idle");

    [Theory]
    [MemberData(nameof(Rows))]
    public void IsDaemonIdle_FixtureRow_GivesTheBunAnswer(string rowName)
    {
        var row = JobFixtures.Row("idle", rowName);

        var idle = DaemonIdle.IsDaemonIdle((int)row.Long("activeSessions"), (int)row.Long("openConnections"), (int)row.Long("enabledJobs"), (int)row.Long("runningServices"));

        Assert.Equal(row.Flag("expect"), idle);
    }

    [Theory]
    [InlineData(0, 0, 0, 0, true)]
    [InlineData(1, 0, 0, 0, false)]
    [InlineData(0, 1, 0, 0, false)]
    [InlineData(0, 0, 1, 0, false)]
    [InlineData(0, 0, 0, 1, false)]
    public void IsDaemonIdle_AnyNonZeroCount_IsNotIdle(int sessions, int connections, int jobs, int services, bool expected)
    {
        Assert.Equal(expected, DaemonIdle.IsDaemonIdle(sessions, connections, jobs, services));
    }
}
