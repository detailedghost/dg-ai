using Dg.Daemon.Gate;

namespace Dg.Daemon.Tests.Gate;

public sealed class PrestartVerdictTests
{
    private static readonly PrestartStamp Expected = new("9.13.0", 16);

    private static PrestartFacts After() =>
        new()
        {
            Expected = Expected,
            Stamp = Expected,
            DbUserVersion = 16,
            JobsVersion = 2,
            ActiveDaemon = null,
            LegacyLayout = false,
        };

    private static ActiveDaemonFact LiveRival() =>
        new(new ActiveDaemonRecord(4242, 47001, "other-instance", "/homes/other", "/states/other", "1.0.0"), true, false);

    [Fact]
    public void Evaluate_EverythingCurrent_HasNoFailureAndNoWarning()
    {
        var verdict = PrestartVerdict.Evaluate(After());

        Assert.Null(verdict.Failure);
        Assert.Empty(verdict.Warnings);
    }

    [Fact]
    public void Evaluate_StampNamesAnotherVersion_FailsAndNamesBothVersions()
    {
        var verdict = PrestartVerdict.Evaluate(After() with { Stamp = new PrestartStamp("9.9.9", 16) });

        Assert.NotNull(verdict.Failure);
        Assert.Contains("9.9.9", verdict.Failure);
        Assert.Contains("9.13.0", verdict.Failure);
    }

    [Fact]
    public void Evaluate_StampNamesAnotherSchema_Fails()
    {
        var verdict = PrestartVerdict.Evaluate(After() with { Stamp = new PrestartStamp("9.13.0", 15) });

        Assert.NotNull(verdict.Failure);
        Assert.Contains("9.13.0", verdict.Failure);
    }

    [Fact]
    public void Evaluate_NoStampAfterTheOneShot_FailsAndNamesTheStampVersionAndTheBinaryVersion()
    {
        var verdict = PrestartVerdict.Evaluate(After() with { Stamp = null });

        Assert.NotNull(verdict.Failure);
        Assert.Contains("stamp version none", verdict.Failure);
        Assert.Contains("binary version 9.13.0", verdict.Failure);
    }

    [Fact]
    public void Evaluate_ConfigStillWithoutJobsVersion_WarnsOnceAndDoesNotFail()
    {
        var verdict = PrestartVerdict.Evaluate(After() with { JobsVersion = null });

        Assert.Null(verdict.Failure);
        var warning = Assert.Single(verdict.Warnings);
        Assert.Contains("jobsVersion", warning);
    }

    [Fact]
    public void Evaluate_DaemonOfAnotherStateDirectoryStillLive_WarnsOnceAndDoesNotFail()
    {
        var verdict = PrestartVerdict.Evaluate(After() with { ActiveDaemon = LiveRival() });

        Assert.Null(verdict.Failure);
        var warning = Assert.Single(verdict.Warnings);
        Assert.Contains("4242", warning);
    }

    [Fact]
    public void Evaluate_BothWarningsHold_GivesTwoLines()
    {
        var verdict = PrestartVerdict.Evaluate(After() with { JobsVersion = null, ActiveDaemon = LiveRival() });

        Assert.Equal(2, verdict.Warnings.Count);
    }

    [Fact]
    public void Evaluate_LegacyPathStillThereAfterAZeroExit_IsAcceptedWithNoLine()
    {
        var verdict = PrestartVerdict.Evaluate(After() with { LegacyLayout = true });

        Assert.Null(verdict.Failure);
        Assert.Empty(verdict.Warnings);
    }
}
