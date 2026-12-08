using Dg.Phone.Receive;

namespace Dg.Phone.Tests.Receive;

public sealed class RosterFlushTests
{
    private static RosterFlushInput Input(
        long now,
        string hash,
        int agents,
        string[] peers,
        Dictionary<string, string>? sent = null,
        PushState? state = null
    ) => new(now, hash, agents, peers, sent ?? [], state);

    private static Dictionary<string, string> Sent(IEnumerable<string> npubs, string hash) =>
        npubs.ToDictionary(npub => npub, _ => hash);

    [Fact]
    public void Plan_Burst_WaitsSendsOnceAndDoesNotSendTheSameHashAgain()
    {
        string[] peers = ["b", "a"];
        var first = RosterFlush.Plan(Input(10, "h1", 1, peers));
        Assert.Empty(first.Send);
        Assert.Equal(10 + RosterFlush.DebounceSeconds, first.State.NotBefore);
        var early = RosterFlush.Plan(Input(11, "h1", 1, peers, state: first.State));
        Assert.Empty(early.Send);
        var due = RosterFlush.Plan(Input(12, "h1", 1, peers, state: early.State));
        Assert.Equal(["a", "b"], due.Send);

        var again = RosterFlush.Plan(Input(20, "h1", 1, peers, Sent(due.Send, "h1"), due.State));

        Assert.Empty(again.Send);
        Assert.False(again.State.Dirty);
    }

    [Fact]
    public void Plan_TwoHashChanges_CollapseIntoTheLatestRoster()
    {
        var start = RosterFlush.Plan(Input(0, "old", 1, ["a"]));

        var changed = RosterFlush.Plan(Input(1, "new", 2, ["a"], state: start.State));

        Assert.Empty(changed.Send);
        Assert.Equal("new", changed.State.Hash);
        Assert.Equal(1 + RosterFlush.DebounceSeconds, changed.State.NotBefore);
    }

    [Fact]
    public void Plan_LongFanout_IsCappedAndTheRestGoesNext()
    {
        var peers = Enumerable.Range(0, RosterFlush.Fanout + 1).Select(i => $"npub{i}").ToArray();
        var waiting = RosterFlush.Plan(Input(0, "h", 1, peers));
        var first = RosterFlush.Plan(
            Input(waiting.State.NotBefore, "h", 1, peers, state: waiting.State)
        );
        Assert.Equal(RosterFlush.Fanout, first.Send.Count);

        var rest = RosterFlush.Plan(
            Input(first.State.NotBefore, "h", 1, peers, Sent(first.Send, "h"), first.State)
        );

        Assert.Single(rest.Send);
        Assert.Empty(RosterFlush.Plan(Input(0, "h", 0, ["a"])).Send);
    }

    [Fact]
    public void Plan_WaitAlreadyLastedTheMaximum_SendsAtOnce()
    {
        var start = RosterFlush.Plan(Input(0, "old", 1, ["a"]));
        var late = RosterFlush.Plan(
            Input(RosterFlush.DebounceMaxSeconds - 1, "new", 1, ["a"], state: start.State)
        );
        Assert.Empty(late.Send);
        Assert.Equal(RosterFlush.DebounceMaxSeconds, late.State.NotBefore);

        var due = RosterFlush.Plan(
            Input(RosterFlush.DebounceMaxSeconds, "new", 1, ["a"], state: late.State)
        );

        Assert.Equal(["a"], due.Send);
    }

    [Fact]
    public void PushState_RoundTripsThroughTheSettingJsonInTheBunKeyOrder()
    {
        var state = new PushState(true, 12, "abc", 10, 3);

        var json = state.ToJson();

        Assert.Equal("""{"dirty":true,"notBefore":12,"hash":"abc","since":10,"cursor":3}""", json);
        Assert.Equal(state, PushState.FromJson(json));
        Assert.Null(PushState.FromJson("""{"dirty":"yes"}"""));
        Assert.Null(PushState.FromJson("not json"));
        Assert.Null(PushState.FromJson(null));
    }
}
