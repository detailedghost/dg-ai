using System.Security.Cryptography;
using System.Text.Json;
using Dg.Phone.Crypto;
using Dg.Phone.Nostr;

namespace Dg.Phone.Tests.Nostr;

public sealed class GiftWrapperTests
{
    private const long TwoDays = 172_800;

    public static TheoryData<string> BuildNames =>
        PhoneFixtures.RowNames(WrapFixtures.BuildFile, "rows");

    private static readonly byte[] SenderSecret = Seed("sender");
    private static readonly byte[] RecipientSecret = Seed("recipient");
    private static readonly string SenderPub = PubOf(SenderSecret);
    private static readonly string RecipientPub = PubOf(RecipientSecret);

    private static byte[] Seed(string label) =>
        SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(label));

    private static string PubOf(byte[] secret) =>
        Convert.ToHexStringLower(Schnorr.GetPublicKey(secret));

    private static KeyEntry RecipientKey() => new("default", RecipientPub, RecipientSecret);

    private sealed class FixedTime(long unixMilliseconds) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() =>
            DateTimeOffset.FromUnixTimeMilliseconds(unixMilliseconds);
    }

    private static NostrEvent OpenSeal(NostrEvent wrap, byte[] recipientSecret)
    {
        var key = Nip44.GetConversationKey(recipientSecret, Convert.FromHexString(wrap.Pubkey));
        var json = Nip44.Decrypt(wrap.Content, key);
        return NostrJson.TryParse(json, out var seal)
            ? seal
            : throw new InvalidOperationException(json);
    }

    private static RumorDraft Receipt() =>
        new(25016, "", [["e", new string('a', 64)], ["dg-busy", "1"]]);

    [Theory]
    [MemberData(nameof(BuildNames))]
    public void Build_FixtureSeeds_ProducesTheBytesNostrToolsProduced(string name)
    {
        var row = PhoneFixtures.Row(WrapFixtures.BuildFile, "rows", name);

        var wrap = GiftWrapper.Build(
            Draft(row),
            row.Bytes("senderSecret"),
            row.Text("recipientPub"),
            row.GetProperty("ephemeral").GetBoolean(),
            Seeds(row.GetProperty("seeds"))
        );

        Assert.Equal(row.Text("wrapJson"), NostrJson.Serialize(wrap));
    }

    [Theory]
    [MemberData(nameof(BuildNames))]
    public void Build_FixtureSeeds_UnwrapsToTheDraftedRumor(string name)
    {
        var row = PhoneFixtures.Row(WrapFixtures.BuildFile, "rows", name);
        var draft = Draft(row);
        var recipient = new KeyEntry("r", row.Text("recipientPub"), row.Bytes("recipientSecret"));
        var wrap = GiftWrapper.Build(
            draft,
            row.Bytes("senderSecret"),
            recipient.Pub,
            row.GetProperty("ephemeral").GetBoolean(),
            Seeds(row.GetProperty("seeds"))
        );

        var result = Nip59.Unwrap(wrap, [recipient]);

        Assert.Equal(UnwrapRejection.None, result.Rejection);
        var rumor = result.Rumor!;
        Assert.Equal(PubOf(row.Bytes("senderSecret")), rumor.Pubkey);
        Assert.Equal(draft.Kind, rumor.Kind);
        Assert.Equal(draft.Content, rumor.Content);
        Assert.Equal(row.GetProperty("seeds").GetProperty("rumorAt").GetInt64(), rumor.CreatedAt);
        WrapFixtures.AssertTags([["p", recipient.Pub], .. draft.Tags], rumor.Tags);
        Assert.Equal(
            rumor.Id,
            EventId.Compute(rumor.Pubkey, rumor.CreatedAt, rumor.Kind, rumor.Tags, rumor.Content)
        );
    }

    [Fact]
    public void WrapTagged_Receipt_UnwrapsForTheRecipientWithPTagFirst()
    {
        var wrapper = new GiftWrapper(TimeProvider.System);

        var wrap = wrapper.WrapTagged(Receipt(), SenderSecret, RecipientPub);
        var result = Nip59.Unwrap(wrap, [RecipientKey()]);

        Assert.Equal(1059, wrap.Kind);
        Assert.Equal([["p", RecipientPub]], wrap.Tags);
        Assert.Equal(UnwrapRejection.None, result.Rejection);
        var rumor = result.Rumor!;
        Assert.Equal(25016, rumor.Kind);
        Assert.Equal("", rumor.Content);
        Assert.Equal(SenderPub, rumor.Pubkey);
        WrapFixtures.AssertTags(
            [["p", RecipientPub], ["e", new string('a', 64)], ["dg-busy", "1"]],
            rumor.Tags
        );
    }

    [Fact]
    public void WrapTagged_WithTheWrapSignature_IsAValidSchnorrEventSignedByTheWrapKey()
    {
        var wrap = new GiftWrapper(TimeProvider.System).WrapTagged(
            Receipt(),
            SenderSecret,
            RecipientPub
        );

        Assert.NotEqual(SenderPub, wrap.Pubkey);
        Assert.Equal(
            wrap.Id,
            EventId.Compute(wrap.Pubkey, wrap.CreatedAt, wrap.Kind, wrap.Tags, wrap.Content)
        );
        Assert.True(
            Schnorr.Verify(
                Convert.FromHexString(wrap.Sig!),
                Convert.FromHexString(wrap.Id!),
                Convert.FromHexString(wrap.Pubkey)
            )
        );
    }

    [Fact]
    public void WrapTagged_Twice_UsesAFreshWrapKeyAndNonce()
    {
        var wrapper = new GiftWrapper(TimeProvider.System);

        var first = wrapper.WrapTagged(Receipt(), SenderSecret, RecipientPub);
        var second = wrapper.WrapTagged(Receipt(), SenderSecret, RecipientPub);

        Assert.NotEqual(first.Pubkey, second.Pubkey);
        Assert.NotEqual(first.Content, second.Content);
        Assert.NotEqual(first.Id, second.Id);
    }

    [Fact]
    public void WrapTagged_Timestamps_BackdateTheSealAndWrapByUpToTwoDaysAndNeverTheRumor()
    {
        var now = 1_800_000_000L;
        var wrapper = new GiftWrapper(new FixedTime(now * 1000));

        for (var i = 0; i < 40; i++)
        {
            var wrap = wrapper.WrapTagged(Receipt(), SenderSecret, RecipientPub);
            var seal = OpenSeal(wrap, RecipientSecret);
            var rumor = Nip59.Unwrap(wrap, [RecipientKey()]).Rumor!;

            Assert.InRange(wrap.CreatedAt, now - TwoDays, now);
            Assert.InRange(seal.CreatedAt, now - TwoDays, now);
            Assert.Equal(13, seal.Kind);
            Assert.Empty(seal.Tags);
            Assert.Equal(SenderPub, seal.Pubkey);
            Assert.Equal(now, rumor.CreatedAt);
        }
    }

    [Theory]
    [InlineData(1_800_000_000_499L, 1_800_000_000L)]
    [InlineData(1_800_000_000_500L, 1_800_000_001L)]
    [InlineData(1_800_000_001_500L, 1_800_000_002L)]
    public void WrapTagged_RumorTime_RoundsHalfUpLikeMathRound(long milliseconds, long expected)
    {
        var wrapper = new GiftWrapper(new FixedTime(milliseconds));

        var rumor = Nip59
            .Unwrap(wrapper.WrapTagged(Receipt(), SenderSecret, RecipientPub), [RecipientKey()])
            .Rumor!;

        Assert.Equal(expected, rumor.CreatedAt);
    }

    [Fact]
    public void WrapEphemeral_Beat_IsKind21059AtTheCurrentSecondWithABackdatedSeal()
    {
        var now = 1_800_000_000L;
        var wrapper = new GiftWrapper(new FixedTime((now * 1000) + 900));

        var wrap = wrapper.WrapEphemeral(new RumorDraft(25017, "", []), SenderSecret, RecipientPub);
        var result = Nip59.Unwrap(wrap, [RecipientKey()]);

        Assert.Equal(21059, wrap.Kind);
        Assert.Equal(now, wrap.CreatedAt);
        Assert.Equal([["p", RecipientPub]], wrap.Tags);
        Assert.InRange(OpenSeal(wrap, RecipientSecret).CreatedAt, now - TwoDays, now + 1);
        Assert.Equal(UnwrapRejection.None, result.Rejection);
        Assert.Equal(25017, result.Rumor!.Kind);
        Assert.Equal(now + 1, result.Rumor.CreatedAt);
    }

    [Fact]
    public void WrapEphemeral_ChatRumor_IsRejectedByTheReceiverAsNotABeat()
    {
        var wrap = new GiftWrapper(TimeProvider.System).WrapEphemeral(
            new RumorDraft(14, "hi", []),
            SenderSecret,
            RecipientPub
        );

        Assert.Equal(
            UnwrapRejection.NotPresenceBeat,
            Nip59.Unwrap(wrap, [RecipientKey()]).Rejection
        );
    }

    [Fact]
    public void WrapProbe_ToOwnKey_CarriesTheProbeRumorInsideAGiftWrap()
    {
        var wrap = new GiftWrapper(TimeProvider.System).WrapProbe(RecipientSecret, RecipientPub);
        var result = Nip59.Unwrap(wrap, [RecipientKey()]);

        Assert.Equal(1059, wrap.Kind);
        Assert.Equal(UnwrapRejection.None, result.Rejection);
        var rumor = result.Rumor!;
        Assert.Equal(14, rumor.Kind);
        Assert.Equal("dg-probe", rumor.Content);
        Assert.Equal(RecipientPub, rumor.Pubkey);
        WrapFixtures.AssertTags([["p", RecipientPub], ["t", "dg-probe"]], rumor.Tags);
    }

    [Theory]
    [InlineData(0u, 0L)]
    [InlineData(1u, 0L)]
    [InlineData(2_147_483_648u, 86_400L)]
    [InlineData(uint.MaxValue, 172_800L)]
    public void Backdate_Draw_MovesTheTimeBackByRoundedFractionOfTwoDays(uint draw, long seconds)
    {
        Assert.Equal(1_800_000_000L - seconds, WrapSeeds.Backdate(1_800_000_000L, draw));
    }

    [Theory]
    [InlineData("")]
    [InlineData("zz")]
    [InlineData("0123")]
    [InlineData("gggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggggg")]
    [InlineData("ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff")]
    public void WrapTagged_InvalidRecipientKey_ThrowsInvalidKey(string recipient)
    {
        var wrapper = new GiftWrapper(TimeProvider.System);

        var error = Assert.Throws<NostrCryptoException>(() =>
            wrapper.WrapTagged(Receipt(), SenderSecret, recipient)
        );

        Assert.Equal(NostrCryptoException.InvalidKey, error.Message);
    }

    [Fact]
    public void WrapTagged_InvalidSenderSecret_ThrowsInvalidKey()
    {
        var wrapper = new GiftWrapper(TimeProvider.System);

        var error = Assert.Throws<NostrCryptoException>(() =>
            wrapper.WrapTagged(Receipt(), [1, 2, 3], RecipientPub)
        );

        Assert.Equal(NostrCryptoException.InvalidKey, error.Message);
    }

    [Fact]
    public void WrapTagged_NullRecipient_Throws()
    {
        var wrapper = new GiftWrapper(TimeProvider.System);

        Assert.Throws<ArgumentNullException>(() =>
            wrapper.WrapTagged(Receipt(), SenderSecret, null!)
        );
    }

    private static RumorDraft Draft(JsonElement row)
    {
        var draft = row.GetProperty("draft");
        return new RumorDraft(
            draft.GetProperty("kind").GetInt32(),
            draft.Text("content"),
            WrapFixtures.Tags(draft.GetProperty("tags"))
        );
    }

    private static WrapSeeds Seeds(JsonElement seeds) =>
        new(
            seeds.Bytes("wrapSecret"),
            seeds.Bytes("sealNonce"),
            seeds.Bytes("sealAux"),
            seeds.Bytes("wrapNonce"),
            seeds.Bytes("wrapAux"),
            seeds.GetProperty("rumorAt").GetInt64(),
            seeds.GetProperty("sealAt").GetInt64(),
            seeds.GetProperty("wrapAt").GetInt64()
        );
}
