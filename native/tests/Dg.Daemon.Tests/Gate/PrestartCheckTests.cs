using Dg.Daemon.Gate;

namespace Dg.Daemon.Tests.Gate;

public sealed class PrestartCheckTests
{
    private static readonly PrestartStamp Expected = new("9.13.0", 16);

    private static PrestartFacts Current() =>
        new()
        {
            Expected = Expected,
            Stamp = Expected,
            DbUserVersion = 16,
            JobsVersion = 2,
            ActiveDaemon = null,
            LegacyLayout = false,
            MigrateGate = false,
            CredLive = false,
            CredentialsUnfenced = false,
        };

    private static ActiveDaemonFact Rival(bool live, bool sameStateDir) =>
        new(new ActiveDaemonRecord(4242, 47001, "other-instance", "/homes/other", "/states/other", "1.0.0"), live, sameStateDir);

    [Fact]
    public void Evaluate_EveryFactCurrent_RunsNothing()
    {
        var decision = PrestartCheck.Evaluate(Current());

        Assert.False(decision.RunOneShot);
        Assert.Equal(PrestartReason.None, decision.Reasons);
    }

    [Fact]
    public void Evaluate_NoStamp_RunsTheOneShot()
    {
        var decision = PrestartCheck.Evaluate(Current() with { Stamp = null });

        Assert.True(decision.RunOneShot);
        Assert.Equal(PrestartReason.StampNotCurrent, decision.Reasons);
    }

    [Theory]
    [InlineData("9.13.1", 16)]
    [InlineData("9.12.0", 16)]
    [InlineData("99.0.0", 16)]
    [InlineData("9.13.0", 15)]
    [InlineData("9.13.0", 17)]
    [InlineData("", 16)]
    public void Evaluate_StampNamesAnotherVersionOrSchema_RunsTheOneShot(string version, int schema)
    {
        var decision = PrestartCheck.Evaluate(Current() with { Stamp = new PrestartStamp(version, schema) });

        Assert.Equal(PrestartReason.StampNotCurrent, decision.Reasons);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(12)]
    [InlineData(15)]
    public void Evaluate_DatabaseBelowTheSchema_RunsTheOneShot(int userVersion)
    {
        var decision = PrestartCheck.Evaluate(Current() with { DbUserVersion = userVersion });

        Assert.Equal(PrestartReason.DbBelowCurrent, decision.Reasons);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(16)]
    [InlineData(17)]
    public void Evaluate_DatabaseMissingOrAtOrAboveTheSchema_RunsNothing(int? userVersion)
    {
        Assert.False(PrestartCheck.Evaluate(Current() with { DbUserVersion = userVersion }).RunOneShot);
    }

    [Fact]
    public void Evaluate_SchemaComesFromTheExpectedStamp_NotFromAConstant()
    {
        var facts = Current() with { Expected = new PrestartStamp("1.0.0", 3), Stamp = new PrestartStamp("1.0.0", 3) };

        Assert.False(PrestartCheck.Evaluate(facts with { DbUserVersion = 3 }).RunOneShot);
        Assert.Equal(PrestartReason.DbBelowCurrent, PrestartCheck.Evaluate(facts with { DbUserVersion = 2 }).Reasons);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(0.0)]
    [InlineData(1.0)]
    [InlineData(1.99)]
    [InlineData(-1.0)]
    public void Evaluate_NoJobsVersionOfTwoOrMore_RunsTheOneShot(double? jobsVersion)
    {
        var decision = PrestartCheck.Evaluate(Current() with { JobsVersion = jobsVersion });

        Assert.Equal(PrestartReason.JobsConfigOld, decision.Reasons);
    }

    [Theory]
    [InlineData(2.0)]
    [InlineData(2.5)]
    [InlineData(3.0)]
    public void Evaluate_JobsVersionTwoOrMore_RunsNothing(double jobsVersion)
    {
        Assert.False(PrestartCheck.Evaluate(Current() with { JobsVersion = jobsVersion }).RunOneShot);
    }

    [Fact]
    public void Evaluate_LiveDaemonOfAnotherStateDirectory_RunsTheOneShot()
    {
        var decision = PrestartCheck.Evaluate(Current() with { ActiveDaemon = Rival(live: true, sameStateDir: false) });

        Assert.Equal(PrestartReason.LiveRival, decision.Reasons);
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, false)]
    [InlineData(false, true)]
    public void Evaluate_RecordThatIsStaleOrOfTheSameStateDirectory_RunsNothing(bool live, bool sameStateDir)
    {
        Assert.False(PrestartCheck.Evaluate(Current() with { ActiveDaemon = Rival(live, sameStateDir) }).RunOneShot);
    }

    [Fact]
    public void Evaluate_LegacySourcePathAtAnotherPathThanItsTarget_RunsTheOneShot()
    {
        var decision = PrestartCheck.Evaluate(Current() with { LegacyLayout = true });

        Assert.Equal(PrestartReason.LegacyLayout, decision.Reasons);
    }

    [Fact]
    public void Evaluate_GateOnAndCredentialsNotLive_RunsTheOneShot()
    {
        var decision = PrestartCheck.Evaluate(Current() with { MigrateGate = true, CredLive = false });

        Assert.True(decision.RunOneShot);
        Assert.Equal(PrestartReason.DgDbNotLive, decision.Reasons);
        Assert.Equal(32, (int)PrestartReason.DgDbNotLive);
    }

    [Fact]
    public void Evaluate_CredentialsLiveButTheOldFileIsNotFenced_RunsTheOneShot()
    {
        var decision = PrestartCheck.Evaluate(Current() with { MigrateGate = true, CredLive = true, CredentialsUnfenced = true });

        Assert.True(decision.RunOneShot);
        Assert.Equal(PrestartReason.CredentialsNotFenced, decision.Reasons);
        Assert.Equal(64, (int)PrestartReason.CredentialsNotFenced);
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, false)]
    [InlineData(false, true)]
    public void Evaluate_GateOffOrCredentialsLive_RunsNothing(bool gate, bool live)
    {
        Assert.False(PrestartCheck.Evaluate(Current() with { MigrateGate = gate, CredLive = live }).RunOneShot);
    }

    [Fact]
    public void Evaluate_SeveralChecksHold_ReportsEachReason()
    {
        var decision = PrestartCheck.Evaluate(
            Current() with
            {
                Stamp = null,
                DbUserVersion = 12,
                JobsVersion = null,
                ActiveDaemon = Rival(live: true, sameStateDir: false),
                LegacyLayout = true,
                MigrateGate = true,
                CredentialsUnfenced = true,
            }
        );

        Assert.Equal(
            PrestartReason.StampNotCurrent
                | PrestartReason.DbBelowCurrent
                | PrestartReason.JobsConfigOld
                | PrestartReason.LiveRival
                | PrestartReason.LegacyLayout
                | PrestartReason.DgDbNotLive
                | PrestartReason.CredentialsNotFenced,
            decision.Reasons
        );
        Assert.True(decision.RunOneShot);
    }

    [Fact]
    public void Evaluate_SameFacts_GiveEqualDecisions()
    {
        var facts = Current() with { Stamp = null };

        Assert.Equal(PrestartCheck.Evaluate(facts), PrestartCheck.Evaluate(facts));
    }

    [Fact]
    public void RecordTypes_AreSealed()
    {
        Assert.True(typeof(PrestartFacts).IsSealed);
        Assert.True(typeof(PrestartDecision).IsSealed);
        Assert.True(typeof(PrestartStamp).IsSealed);
    }
}
