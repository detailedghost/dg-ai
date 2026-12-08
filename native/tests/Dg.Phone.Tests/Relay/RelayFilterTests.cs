using System.Text;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class RelayFilterTests
{
    private const string Own = "aa";

    private static NostrEvent Wrap(
        int kind = 1059,
        long createdAt = 1000,
        string? to = Own,
        string? id = "id1"
    ) =>
        new()
        {
            Id = id,
            Pubkey = "bb",
            CreatedAt = createdAt,
            Kind = kind,
            Tags = to is null
                ? []
                :
                [
                    ["p", to],
                ],
            Content = "",
        };

    private static string Json(RelayFilter filter) => Encoding.UTF8.GetString(filter.ToJson());

    [Fact]
    public void ToJson_InboxFilter_WritesKindsPTagsSinceInOrder() =>
        Assert.Equal(
            """{"kinds":[1059],"#p":["aa","bb"],"since":123}""",
            Json(
                new RelayFilter
                {
                    Kinds = [1059],
                    PTags = ["aa", "bb"],
                    Since = 123,
                }
            )
        );

    [Fact]
    public void ToJson_IdLookup_WritesIdsAndLimit() =>
        Assert.Equal(
            """{"ids":["x"],"limit":1}""",
            Json(new RelayFilter { Ids = ["x"], Limit = 1 })
        );

    [Fact]
    public void ToJson_NoFields_WritesAnEmptyObject() =>
        Assert.Equal("{}", Json(new RelayFilter()));

    [Fact]
    public void Matches_EveryPresentFieldAgrees_ReturnsTrue() =>
        Assert.True(
            new RelayFilter
            {
                Ids = ["id1"],
                Kinds = [1059, 21059],
                PTags = [Own],
                Since = 1000,
            }.Matches(Wrap())
        );

    [Fact]
    public void Matches_NoFields_ReturnsTrue() => Assert.True(new RelayFilter().Matches(Wrap()));

    [Fact]
    public void Matches_KindNotListed_ReturnsFalse() =>
        Assert.False(new RelayFilter { Kinds = [1059] }.Matches(Wrap(kind: 14)));

    [Fact]
    public void Matches_BeforeSince_ReturnsFalse() =>
        Assert.False(new RelayFilter { Since = 1001 }.Matches(Wrap(createdAt: 1000)));

    [Fact]
    public void Matches_AtSince_ReturnsTrue() =>
        Assert.True(new RelayFilter { Since = 1000 }.Matches(Wrap(createdAt: 1000)));

    [Fact]
    public void Matches_ZeroSince_IsNotChecked() =>
        Assert.True(new RelayFilter { Since = 0 }.Matches(Wrap(createdAt: -5)));

    [Fact]
    public void Matches_PTagForSomeoneElse_ReturnsFalse() =>
        Assert.False(new RelayFilter { PTags = [Own] }.Matches(Wrap(to: "cc")));

    [Fact]
    public void Matches_NoPTagAtAll_ReturnsFalse() =>
        Assert.False(new RelayFilter { PTags = [Own] }.Matches(Wrap(to: null)));

    [Fact]
    public void Matches_IdNotListed_ReturnsFalse() =>
        Assert.False(new RelayFilter { Ids = ["other"] }.Matches(Wrap()));

    [Fact]
    public void Matches_IdFilterOnAnEventWithoutId_ReturnsFalse() =>
        Assert.False(new RelayFilter { Ids = ["id1"] }.Matches(Wrap(id: null)));
}
