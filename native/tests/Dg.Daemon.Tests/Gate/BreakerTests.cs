using Dg.Daemon.Gate;

namespace Dg.Daemon.Tests.Gate;

public sealed class BreakerTests
{
    private const string Version = "9.9.9-fixture";
    private const long Minute = 60_000;
    private const long Now = 1_800_000_000_000;

    private static BreakerFile Of(bool open, params long[] starts) => new(Version, starts, open);

    [Fact]
    public void Evaluate_NoFile_AllowsAndRecordsTheStart()
    {
        var decision = Breaker.Evaluate(null, Now, Version, force: false);

        Assert.False(decision.Refused);
        Assert.Equal([Now], decision.File.Starts);
        Assert.False(decision.File.Open);
        Assert.Equal(Version, decision.File.Version);
    }

    [Fact]
    public void Evaluate_OneStartInsideTheWindow_AllowsAndKeepsTheLatchClosed()
    {
        var decision = Breaker.Evaluate(Of(false, Now - Minute), Now, Version, force: false);

        Assert.False(decision.Refused);
        Assert.Equal([Now - Minute, Now], decision.File.Starts);
        Assert.False(decision.File.Open);
    }

    [Fact]
    public void Evaluate_ThirdStartInsideTheWindow_RunsAndOpensTheLatch()
    {
        var decision = Breaker.Evaluate(Of(false, Now - 2 * Minute, Now - Minute), Now, Version, force: false);

        Assert.False(decision.Refused);
        Assert.True(decision.File.Open);
        Assert.Equal([Now - 2 * Minute, Now - Minute, Now], decision.File.Starts);
    }

    [Fact]
    public void Evaluate_StartAfterTheThirdOpensTheLatch_RefusesThirteenMinutesLater()
    {
        var third = Breaker.Evaluate(Of(false, Now - 2 * Minute, Now - Minute), Now, Version, force: false);

        var fourth = Breaker.Evaluate(third.File, Now + 13 * Minute, Version, force: false);

        Assert.True(fourth.Refused);
        Assert.Equal(third.File, fourth.File);
    }

    [Fact]
    public void Evaluate_ThirdStartRunsAndOpensTheLatch_TheFourthIsRefusedAndAddsNoTime()
    {
        var third = Breaker.Evaluate(Of(false, Now - 2 * Minute, Now - Minute), Now, Version, force: false);

        var fourth = Breaker.Evaluate(third.File, Now + Minute, Version, force: false);

        Assert.False(third.Refused);
        Assert.True(third.File.Open);
        Assert.Equal(3, third.File.Starts.Count);
        Assert.True(fourth.Refused);
        Assert.True(fourth.File.Open);
        Assert.Equal(third.File.Starts, fourth.File.Starts);
    }

    [Fact]
    public void Evaluate_StartsAtMinutesZeroOneAndTwo_RefuseTheStartAtMinuteThirteenBecauseTheLatchIsOpen()
    {
        var first = Breaker.Evaluate(null, Now, Version, force: false);
        var second = Breaker.Evaluate(first.File, Now + Minute, Version, force: false);
        var third = Breaker.Evaluate(second.File, Now + 2 * Minute, Version, force: false);

        var late = Breaker.Evaluate(third.File, Now + 13 * Minute, Version, force: false);

        Assert.All(new[] { first, second, third }, decision => Assert.False(decision.Refused));
        Assert.True(third.File.Open);
        Assert.True(late.Refused);
        Assert.Equal(third.File.Starts, late.File.Starts);
    }

    [Fact]
    public void Evaluate_FileWithThreeRecentStartsButNotMarkedOpen_RefusesLatchesAndAddsNoTime()
    {
        var file = Of(false, Now - 3 * Minute, Now - 2 * Minute, Now - Minute);

        var decision = Breaker.Evaluate(file, Now, Version, force: false);

        Assert.True(decision.Refused);
        Assert.True(decision.File.Open);
        Assert.Equal(file.Starts, decision.File.Starts);
    }

    [Fact]
    public void Evaluate_OpenBreakerLongAfterTheWindow_StaysOpenBecauseItIsALatch()
    {
        var file = Of(true, Now - 90 * Minute, Now - 89 * Minute, Now - 88 * Minute);

        var decision = Breaker.Evaluate(file, Now, Version, force: false);

        Assert.True(decision.Refused);
        Assert.True(decision.File.Open);
    }

    [Fact]
    public void Evaluate_StartsAtZeroFiveAndElevenMinutes_NeverOpenTheBreaker()
    {
        var first = Breaker.Evaluate(null, Now, Version, force: false);
        var second = Breaker.Evaluate(first.File, Now + 5 * Minute, Version, force: false);
        var third = Breaker.Evaluate(second.File, Now + 11 * Minute, Version, force: false);

        Assert.All(new[] { first, second, third }, decision => Assert.False(decision.Refused));
        Assert.False(third.File.Open);
        Assert.Equal([Now + 5 * Minute, Now + 11 * Minute], third.File.Starts);
        Assert.False(first.File.Open);
        Assert.False(second.File.Open);
    }

    [Fact]
    public void Evaluate_VersionDiffersFromTheFile_ClearsTheListAndTheLatch()
    {
        var file = new BreakerFile("1.0.0", [Now - 3 * Minute, Now - 2 * Minute, Now - Minute], true);

        var decision = Breaker.Evaluate(file, Now, Version, force: false);

        Assert.False(decision.Refused);
        Assert.False(decision.File.Open);
        Assert.Equal([Now], decision.File.Starts);
        Assert.Equal(Version, decision.File.Version);
    }

    [Fact]
    public void Evaluate_ForceOnAnOpenBreaker_ClearsThenCountsThisStartOnce()
    {
        var file = Of(true, Now - 3 * Minute, Now - 2 * Minute, Now - Minute);

        var decision = Breaker.Evaluate(file, Now, Version, force: true);

        Assert.False(decision.Refused);
        Assert.False(decision.File.Open);
        Assert.Equal([Now], decision.File.Starts);
    }

    [Fact]
    public void Evaluate_ForceOnAClosedBreakerWithStarts_DropsTheOldStarts()
    {
        var decision = Breaker.Evaluate(Of(false, Now - Minute, Now - 2 * Minute), Now, Version, force: true);

        Assert.Equal([Now], decision.File.Starts);
    }

    [Fact]
    public void Evaluate_StartTimesInTheFuture_AreDropped()
    {
        var decision = Breaker.Evaluate(Of(false, Now + Minute, Now + 2 * Minute, Now + 3 * Minute), Now, Version, force: false);

        Assert.False(decision.Refused);
        Assert.Equal([Now], decision.File.Starts);
    }

    [Fact]
    public void Evaluate_ThreeFutureStartsAndNoOthers_DoNotOpenTheBreaker()
    {
        var decision = Breaker.Evaluate(Of(false, Now + Minute, Now + Minute, Now + Minute), Now, Version, force: false);

        Assert.False(decision.Refused);
        Assert.False(decision.File.Open);
    }

    [Fact]
    public void Evaluate_StartExactlyAtTheEdgeOfTheWindow_IsNotCounted()
    {
        var decision = Breaker.Evaluate(Of(false, Now - Breaker.WindowMs, Now - 2 * Minute, Now - Minute), Now, Version, force: false);

        Assert.False(decision.Refused);
        Assert.Equal([Now - 2 * Minute, Now - Minute, Now], decision.File.Starts);
    }

    [Fact]
    public void Forget_RemovesOnlyTheNamedStartTime()
    {
        var file = Of(false, Now - 2 * Minute, Now - Minute, Now);

        var forgotten = Breaker.Forget(file, Now);

        Assert.Equal([Now - 2 * Minute, Now - Minute], forgotten.Starts);
        Assert.False(forgotten.Open);
        Assert.Equal(file.Version, forgotten.Version);
    }

    [Fact]
    public void Forget_StartThatOpenedTheLatch_ClosesItAgain()
    {
        var forgotten = Breaker.Forget(Of(true, Now - 2 * Minute, Now - Minute, Now), Now);

        Assert.False(forgotten.Open);
        Assert.Equal([Now - 2 * Minute, Now - Minute], forgotten.Starts);
    }

    [Fact]
    public void Forget_AfterTheThirdStartLatched_ReopensNothingAndKeepsTwoStarts()
    {
        var third = Breaker.Evaluate(Of(false, Now - 2 * Minute, Now - Minute), Now, Version, force: false);

        var forgotten = Breaker.Forget(third.File, Now);

        Assert.True(third.File.Open);
        Assert.False(forgotten.Open);
        Assert.Equal([Now - 2 * Minute, Now - Minute], forgotten.Starts);
        Assert.False(Breaker.Evaluate(forgotten, Now + Minute, Version, force: false).Refused);
    }

    [Fact]
    public void Forget_TimeThatIsNotInTheList_ReturnsTheSameFile()
    {
        var file = Of(true, Now - Minute);

        Assert.Same(file, Breaker.Forget(file, Now));
    }

    [Fact]
    public void Forget_DuplicateTimes_RemovesOneOfThem()
    {
        var forgotten = Breaker.Forget(Of(false, Now, Now), Now);

        Assert.Equal([Now], forgotten.Starts);
    }
}
