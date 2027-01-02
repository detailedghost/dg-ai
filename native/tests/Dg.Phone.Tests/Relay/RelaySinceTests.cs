using System.Text;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Tests.Relay;

public sealed class RelaySinceTests
{
    public static TheoryData<string> Rows => PhoneFixtures.RowNames("relay/since.json", "rows");

    [Fact]
    public void Constants_MatchTheBunListener()
    {
        using var document = PhoneFixtures.Load("relay/since.json");
        var root = document.RootElement;

        Assert.Equal(PhoneDb.LookbackSeconds, root.GetProperty("lookbackSeconds").GetInt64());
        Assert.Equal(PhoneDb.MessageTtlSeconds, root.GetProperty("ttlSeconds").GetInt64());
        Assert.Equal(RelaySince.MarginSeconds, root.GetProperty("marginSeconds").GetInt64());
    }

    [Theory]
    [MemberData(nameof(Rows))]
    public void Compute_FixtureRow_MatchesRelaySince(string name)
    {
        var row = PhoneFixtures.Row("relay/since.json", "rows", name);

        var since = row.TryGetProperty("margin", out var margin)
            ? RelaySince.Compute(
                row.GetProperty("cursor").GetInt64(),
                row.GetProperty("now").GetInt64(),
                PhoneDb.LookbackSeconds,
                PhoneDb.MessageTtlSeconds,
                margin.GetInt64()
            )
            : RelaySince.Compute(
                row.GetProperty("cursor").GetInt64(),
                row.GetProperty("now").GetInt64(),
                PhoneDb.LookbackSeconds,
                PhoneDb.MessageTtlSeconds
            );

        Assert.Equal(row.GetProperty("since").GetInt64(), since);
    }

    [Fact]
    public void CatchUp_AnyCursor_AsksOnlyForGiftWrapsToEveryOwnKey()
    {
        var filter = InboxFilters.CatchUp(["aa", "bb"], 1_800_000_000, 1_800_000_010);

        Assert.Equal(
            $$"""{"kinds":[1059],"#p":["aa","bb"],"since":{{1_800_000_000 - 172_800 - 3_600}},"limit":5000}""",
            Encoding.UTF8.GetString(filter.ToJson())
        );
    }

    [Fact]
    public void CatchUp_ZeroCursor_NeverLooksFurtherBackThanTheMessageTtl() =>
        Assert.Equal(
            1_800_000_000 - PhoneDb.MessageTtlSeconds,
            InboxFilters.CatchUp(["aa"], 0, 1_800_000_000).Since
        );

    [Fact]
    public void Live_AnyCursor_AddsTheEphemeralWrapKind()
    {
        var filter = InboxFilters.Live(["aa"], 1_800_000_000, 1_800_000_010);

        Assert.Equal([1059, 21059], filter.Kinds);
        Assert.Equal(["aa"], filter.PTags);
        Assert.Equal(
            InboxFilters.CatchUp(["aa"], 1_800_000_000, 1_800_000_010).Since,
            filter.Since
        );
    }

    [Fact]
    public void ForReconnect_RecentWrap_KeepsTheNip17LookbackBehindThatWrap()
    {
        const long start = 1_800_000_000;
        const long now = start + 1_000;
        const long last = now - 20;
        var original = RelaySince.Compute(
            start,
            start,
            PhoneDb.LookbackSeconds,
            PhoneDb.MessageTtlSeconds
        );

        var since = RelaySince.ForReconnect(
            last,
            now,
            original,
            PhoneDb.LookbackSeconds,
            PhoneDb.MessageTtlSeconds
        );

        Assert.Equal(last - PhoneDb.LookbackSeconds - RelaySince.MarginSeconds, since);
        Assert.True(since < last);
        Assert.True(since > original);
    }

    [Fact]
    public void ForReconnect_BackdatedLastWrap_DoesNotLookFurtherBackThanTheOriginalSince()
    {
        const long now = 1_800_000_000;
        var original = RelaySince.Compute(
            now,
            now,
            PhoneDb.LookbackSeconds,
            PhoneDb.MessageTtlSeconds
        );
        var last = original + 10;

        var since = RelaySince.ForReconnect(
            last,
            now,
            original,
            PhoneDb.LookbackSeconds,
            PhoneDb.MessageTtlSeconds
        );

        Assert.Equal(original, since);
    }

    [Fact]
    public void ForReconnect_OldLastWrap_NeverLooksFurtherBackThanTheMessageTtl()
    {
        const long now = 1_800_000_000;
        var since = RelaySince.ForReconnect(
            0,
            now,
            originalSince: null,
            PhoneDb.LookbackSeconds,
            PhoneDb.MessageTtlSeconds
        );

        Assert.Equal(now - PhoneDb.MessageTtlSeconds, since);
    }
}
