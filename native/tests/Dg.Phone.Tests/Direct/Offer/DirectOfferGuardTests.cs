using Dg.Phone.Direct.Offer;
using Dg.Phone.Nostr;

namespace Dg.Phone.Tests.Direct.Offer;

public sealed class DirectOfferGuardTests
{
    private const long Now = 1_800_000_000;
    private const string Alice = "a1";

    private sealed class Recorder : IDirectOffers
    {
        public List<DirectOffer> Seen { get; } = [];

        public void Offered(DirectOffer offer) => Seen.Add(offer);
    }

    private static DirectBody Body(
        DirectOp op = DirectOp.Offer,
        string sid = "0123456789abcdef",
        long exp = Now + 60
    ) => new(op, sid, exp, new string('c', 64), null, []);

    private static DirectRumor Rumor(
        DirectBody body,
        string id = "r1",
        int wrapKind = NostrKinds.GiftWrap,
        bool contact = true,
        long at = Now,
        string from = Alice
    ) =>
        new(id, "w-" + id, wrapKind, from, "default", at, contact, [[NostrTags.Direct, DirectBodyCodec.Encode(body)]]);

    private static DirectRumor WithTags(IReadOnlyList<IReadOnlyList<string>> tags) =>
        new("r1", "w1", NostrKinds.GiftWrap, Alice, "default", Now, true, tags);

    [Fact]
    public void Admit_ValidOffer_GivesTheBodyToTheSeam()
    {
        var seam = new Recorder();

        var verdict = new DirectOfferGuard(seam).Admit(Rumor(Body()), Now);

        Assert.Equal(DirectVerdict.Accepted, verdict);
        var offer = Assert.Single(seam.Seen);
        Assert.Equal((Alice, "default", "w-r1"), (offer.From, offer.KeyId, offer.WrapId));
        Assert.Equal("0123456789abcdef", offer.Body.Sid);
    }

    [Fact]
    public void Admit_WrapKind21059_IsDropped()
    {
        var seam = new Recorder();

        var verdict = new DirectOfferGuard(seam).Admit(
            Rumor(Body(), wrapKind: NostrKinds.EphemeralGiftWrap),
            Now
        );

        Assert.Equal(DirectVerdict.WrongWrapKind, verdict);
        Assert.Empty(seam.Seen);
    }

    [Fact]
    public void Admit_SignerThatIsNotAContact_IsDropped()
    {
        var seam = new Recorder();

        Assert.Equal(
            DirectVerdict.NotContact,
            new DirectOfferGuard(seam).Admit(Rumor(Body(), contact: false), Now)
        );
        Assert.Empty(seam.Seen);
    }

    [Theory]
    [InlineData(-300, true)]
    [InlineData(300, true)]
    [InlineData(-301, false)]
    [InlineData(301, false)]
    [InlineData(360, false)]
    public void Admit_RumorAge_IsLimitedToFiveMinutesEitherWay(long age, bool accepted)
    {
        var seam = new Recorder();

        var verdict = new DirectOfferGuard(seam).Admit(
            Rumor(Body(), at: Now - age),
            Now
        );

        Assert.Equal(accepted ? DirectVerdict.Accepted : DirectVerdict.OutsideSkew, verdict);
        Assert.Equal(accepted ? 1 : 0, seam.Seen.Count);
    }

    [Fact]
    public void Admit_RumorIdSeenBefore_IsDropped()
    {
        var seam = new Recorder();
        var guard = new DirectOfferGuard(seam);
        guard.Admit(Rumor(Body(sid: "aaaaaaaaaaaaaaaa")), Now);

        var verdict = guard.Admit(Rumor(Body(sid: "bbbbbbbbbbbbbbbb")), Now);

        Assert.Equal(DirectVerdict.ReplayedRumor, verdict);
        Assert.Single(seam.Seen);
    }

    [Fact]
    public void Admit_SidSeenBeforeUnderANewRumorId_IsDropped()
    {
        var seam = new Recorder();
        var guard = new DirectOfferGuard(seam);
        guard.Admit(Rumor(Body(), id: "r1"), Now);

        var verdict = guard.Admit(Rumor(Body(), id: "r2"), Now);

        Assert.Equal(DirectVerdict.ReplayedSid, verdict);
        Assert.Single(seam.Seen);
    }

    [Fact]
    public void Admit_CloseAfterTheOfferOfTheSameSid_IsAccepted()
    {
        var seam = new Recorder();
        var guard = new DirectOfferGuard(seam);
        guard.Admit(Rumor(Body(), id: "r1"), Now);

        var verdict = guard.Admit(Rumor(Body(DirectOp.Close), id: "r2"), Now);

        Assert.Equal(DirectVerdict.Accepted, verdict);
    }

    [Fact]
    public void Admit_SameSidFromAnotherContact_IsAccepted()
    {
        var guard = new DirectOfferGuard(new Recorder());
        guard.Admit(Rumor(Body(), id: "r1"), Now);

        Assert.Equal(
            DirectVerdict.Accepted,
            guard.Admit(Rumor(Body(), id: "r2", from: "b2"), Now)
        );
    }

    [Fact]
    public void Admit_ReplayEntries_ExpireAfterOneHour()
    {
        var guard = new DirectOfferGuard(new Recorder());
        guard.Admit(Rumor(Body(), id: "r1"), Now);

        var later = Now + DirectOfferGuard.ReplaySeconds + 1;
        var verdict = guard.Admit(Rumor(Body(exp: later + 60), id: "r1", at: later), later);

        Assert.Equal(DirectVerdict.Accepted, verdict);
    }

    [Fact]
    public void Admit_MoreThan256RumorIds_ForgetsTheOldest()
    {
        var guard = new DirectOfferGuard(new Recorder());
        for (var i = 0; i <= DirectOfferGuard.ReplayLimit; i++)
            guard.Admit(Rumor(Body(sid: $"{i:x16}"), id: $"r{i}"), Now);

        Assert.Equal(
            DirectVerdict.Accepted,
            guard.Admit(Rumor(Body(sid: $"{999:x16}"), id: "r0"), Now)
        );
        Assert.Equal(
            DirectVerdict.ReplayedRumor,
            guard.Admit(Rumor(Body(sid: $"{999:x16}"), id: "r256"), Now)
        );
    }

    [Fact]
    public void Admit_OneContactFloodingIds_DoesNotEvictAnotherContactsEntries()
    {
        var guard = new DirectOfferGuard(new Recorder());
        guard.Admit(Rumor(Body(), id: "mine"), Now);
        for (var i = 0; i < DirectOfferGuard.ReplayLimit * 2; i++)
            guard.Admit(Rumor(Body(sid: $"{i:x16}"), id: $"f{i}", from: "b2"), Now);

        Assert.Equal(DirectVerdict.ReplayedRumor, guard.Admit(Rumor(Body(sid: "ffffffffffffffff"), id: "mine"), Now));
    }

    [Fact]
    public void Admit_MoreThanTheContactBound_ForgetsTheOldestContactOnly()
    {
        var guard = new DirectOfferGuard(new Recorder());
        for (var i = 0; i <= DirectOfferGuard.ContactLimit; i++)
            guard.Admit(Rumor(Body(), id: $"r{i}", from: $"c{i}"), Now);

        Assert.Equal(DirectVerdict.Accepted, guard.Admit(Rumor(Body(), id: "r0", from: "c0"), Now));
        Assert.Equal(
            DirectVerdict.ReplayedRumor,
            guard.Admit(Rumor(Body(sid: "ffffffffffffffff"), id: $"r{DirectOfferGuard.ContactLimit}", from: $"c{DirectOfferGuard.ContactLimit}"), Now)
        );
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public void Admit_ExpThatIsNotInTheFuture_IsDropped(long offset)
    {
        var seam = new Recorder();

        var verdict = new DirectOfferGuard(seam).Admit(Rumor(Body(exp: Now + offset)), Now);

        Assert.Equal(DirectVerdict.Expired, verdict);
        Assert.Empty(seam.Seen);
    }

    [Theory]
    [InlineData(DirectOfferGuard.MaxLifeSeconds + 1)]
    [InlineData(long.MaxValue - Now)]
    public void Admit_ExpFarAfterTheRumor_IsDroppedAndDoesNotBlockTheNextOne(long life)
    {
        var seam = new Recorder();
        var guard = new DirectOfferGuard(seam);

        var verdict = guard.Admit(Rumor(Body(DirectOp.Close, exp: Now + life), id: "far"), Now);

        Assert.Equal(DirectVerdict.ExpiresTooLate, verdict);
        Assert.Empty(seam.Seen);
        Assert.Equal(
            DirectVerdict.Accepted,
            guard.Admit(Rumor(Body(DirectOp.Close, exp: Now + DirectOfferGuard.MaxLifeSeconds)), Now)
        );
    }

    [Theory]
    [InlineData(long.MinValue)]
    [InlineData(long.MaxValue)]
    [InlineData(long.MinValue + Now)]
    public void Admit_ExtremeTimestamp_IsOutsideSkewAndNeverThrows(long at) =>
        Assert.Equal(
            DirectVerdict.OutsideSkew,
            new DirectOfferGuard(new Recorder()).Admit(Rumor(Body(), at: at), Now)
        );

    [Fact]
    public void Admit_ExpiredOfferFromAFullTable_DoesNotEvictAnotherContact()
    {
        var guard = new DirectOfferGuard(new Recorder());
        for (var i = 0; i < DirectOfferGuard.ContactLimit; i++)
            guard.Admit(Rumor(Body(), id: $"r{i}", from: $"c{i}"), Now);

        guard.Admit(Rumor(Body(exp: Now - 1), id: "late", from: "new"), Now);

        Assert.Equal(DirectVerdict.ReplayedRumor, guard.Admit(Rumor(Body(sid: "ffffffffffffffff"), id: "r0", from: "c0"), Now));
    }

    [Fact]
    public void Admit_ExpiredOffer_DoesNotBlockTheRefreshedOfferOfTheSameSid()
    {
        var guard = new DirectOfferGuard(new Recorder());
        guard.Admit(Rumor(Body(exp: Now - 1), id: "r1"), Now);

        Assert.Equal(DirectVerdict.Accepted, guard.Admit(Rumor(Body(), id: "r2"), Now));
    }

    [Fact]
    public void Admit_BodylessTagBesideAValidOne_IsDropped()
    {
        var body = DirectBodyCodec.Encode(Body());

        Assert.Equal(
            DirectVerdict.BadBody,
            new DirectOfferGuard(new Recorder()).Admit(
                WithTags([[NostrTags.Direct], [NostrTags.Direct, body]]),
                Now
            )
        );
    }

    [Fact]
    public void Admit_NoTagOrTwoTags_IsDropped()
    {
        var guard = new DirectOfferGuard(new Recorder());
        var body = DirectBodyCodec.Encode(Body());

        Assert.Equal(DirectVerdict.BadBody, guard.Admit(WithTags([["p", "x"]]), Now));
        Assert.Equal(
            DirectVerdict.BadBody,
            guard.Admit(WithTags([[NostrTags.Direct, body], [NostrTags.Direct, body]]), Now)
        );
        Assert.Equal(DirectVerdict.BadBody, guard.Admit(WithTags([[NostrTags.Direct]]), Now));
    }

    [Fact]
    public void Admit_UnknownVersion_IsIgnoredAndLeavesNoReplayEntry()
    {
        var seam = new Recorder();
        var guard = new DirectOfferGuard(seam);
        var v2 = DirectBodyCodec.Encode(Body()).Replace("\"v\":1", "\"v\":2");

        var verdict = guard.Admit(WithTags([[NostrTags.Direct, v2]]), Now);

        Assert.Equal(DirectVerdict.UnknownVersion, verdict);
        Assert.Equal(DirectVerdict.Accepted, guard.Admit(Rumor(Body()), Now));
    }

    [Fact]
    public void Admit_TenThousandRandomBodies_NeverThrows()
    {
        var random = new Random(25019);
        var guard = new DirectOfferGuard(new Recorder());

        for (var i = 0; i < 10_000; i++)
        {
            var body =
                i % 2 == 0
                    ? new string(
                        Enumerable
                            .Range(0, random.Next(0, 200))
                            .Select(_ => "{}[]\":,0a1vopsidxpt."[random.Next(19)])
                            .ToArray()
                    )
                    : DirectBodyCodecTests.Splice(random, DirectFixtures.Body("answer"));

            var thrown = Record.Exception(() => guard.Admit(WithTags([[NostrTags.Direct, body]]), Now));

            Assert.Null(thrown);
        }
    }
}
