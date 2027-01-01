using Dg.Phone.Direct.Offer;
using Dg.Phone.Nostr;

namespace Dg.Phone.Tests.Direct.Offer;

public sealed class DirectOfferWrapTests
{
    public static TheoryData<string> AllWraps => DirectFixtures.WrapNames();

    private static NostrEvent Build(string name)
    {
        var row = DirectFixtures.Wrap(name);
        return GiftWrapper.Build(
            new RumorDraft(NostrKinds.DirectOffer, "", [[NostrTags.Direct, row.Text("body")]]),
            row.Bytes("senderSecret"),
            DirectFixtures.RecipientKey().Pub,
            row.GetProperty("ephemeral").GetBoolean(),
            DirectFixtures.Seeds(name)
        );
    }

    [Theory]
    [MemberData(nameof(AllWraps))]
    public void Build_FixtureSeeds_ProducesTheBytesNostrToolsProduced(string name) =>
        Assert.Equal(DirectFixtures.Wrap(name).Text("wrapJson"), NostrJson.Serialize(Build(name)));

    [Fact]
    public void Constants_NameKind25019AndTheDirectTag()
    {
        Assert.Equal(25019, NostrKinds.DirectOffer);
        Assert.Equal("dg-direct", NostrTags.Direct);
        Assert.False(NostrKinds.IsControl(NostrKinds.DirectOffer));
    }

    [Theory]
    [InlineData("offer")]
    [InlineData("answer")]
    [InlineData("close")]
    public void Unwrap_GoldenWrap_YieldsTheGoldenBodyInTheDirectTag(string name)
    {
        var opened = Nip59.Unwrap(DirectFixtures.WrapEvent(name), [DirectFixtures.RecipientKey()]);

        Assert.Equal(UnwrapRejection.None, opened.Rejection);
        Assert.Equal(NostrKinds.DirectOffer, opened.Rumor!.Kind);
        Assert.Equal(["p", DirectFixtures.RecipientKey().Pub], opened.Rumor.Tags[0]);
        Assert.Equal([NostrTags.Direct, DirectFixtures.Body(name)], opened.Rumor.Tags[1]);
    }

    [Fact]
    public void Unwrap_OfferInAnEphemeralWrap_IsRejectedBeforeTheBodyIsRead() =>
        Assert.Equal(
            UnwrapRejection.NotPresenceBeat,
            Nip59.Unwrap(
                DirectFixtures.WrapEvent("offer-ephemeral"),
                [DirectFixtures.RecipientKey()]
            ).Rejection
        );
}
