using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class AdmitPassesTests
{
    [Fact]
    public void Run_MessageBeforeItsRing_RetriesAfterTheRingGrowsTheGateAndDropsAStrangerOnce()
    {
        List<string> seen = [];
        HashSet<string> introduced = [];

        var outcome = AdmitPasses.Run<string, string, string>(["msg", "ring", "stranger"], item =>
        {
            seen.Add(item);
            if (item == "stranger")
                return AdmitDecision<string, string>.Reject("s", retry: false);
            if (item == "msg" && !introduced.Contains("ada"))
                return AdmitDecision<string, string>.Reject("m", retry: true);
            if (item == "ring")
            {
                introduced.Add("ada");
                return AdmitDecision<string, string>.Admit("ring", grew: true);
            }
            return AdmitDecision<string, string>.Admit(item, grew: false);
        });

        Assert.Equal(["ring", "msg"], outcome.Admitted);
        Assert.Equal(["s"], outcome.Drops);
        Assert.Equal(["stranger"], seen.Where(item => item == "stranger"));
        Assert.Equal(2, seen.Count(item => item == "msg"));
    }

    [Fact]
    public void Run_RetryableMessageAndNobodyNewInTheBatch_DropsIt()
    {
        var outcome = AdmitPasses.Run<string, string, string>(["alone"], _ =>
            AdmitDecision<string, string>.Reject("alone", retry: true)
        );

        Assert.Empty(outcome.Admitted);
        Assert.Equal(["alone"], outcome.Drops);
    }

    [Fact]
    public void Run_EmptyBatch_ReturnsNothingAndNeverAsks()
    {
        var asked = false;

        var outcome = AdmitPasses.Run<string, string, string>([], _ =>
        {
            asked = true;
            return AdmitDecision<string, string>.Admit("x", grew: false);
        });

        Assert.Empty(outcome.Admitted);
        Assert.Empty(outcome.Drops);
        Assert.False(asked);
    }

    [Fact]
    public void Run_StillUnmatchedAfterTheLastGrowth_DropsEachRetriedItemOnce()
    {
        var calls = 0;

        var outcome = AdmitPasses.Run<string, string, string>(["grow", "late"], item =>
        {
            calls++;
            return item == "grow"
                ? AdmitDecision<string, string>.Admit("grow", grew: calls == 1)
                : AdmitDecision<string, string>.Reject("late", retry: true);
        });

        Assert.Equal(["grow"], outcome.Admitted);
        Assert.Equal(["late"], outcome.Drops);
        Assert.Equal(3, calls);
    }
}
