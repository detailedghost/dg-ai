using System.Text.Json;
using Dg.Phone.Crypto;
using Dg.Phone.Nostr;
using Dg.Phone.Send;
using Dg.Phone.Tests.Nostr;

namespace Dg.Phone.Tests.Send;

public sealed class WrapBuildTests
{
    public static TheoryData<int> Rows => SendFixtures.Indexes(SendFixtures.Wraps, "rows");

    [Theory]
    [MemberData(nameof(Rows))]
    public void Build_FixtureSeeds_ProducesTheBytesNostrToolsProducedForTheRumorBunSent(int index)
    {
        var row = SendFixtures.At(SendFixtures.Wraps, index, "rows");
        var scenario = Scenario(row.Text("scenario"));
        var secret = row.Bytes("senderSecret");
        var seeds = Seeds(row.GetProperty("seeds"));
        var wrapper = new GiftWrapper(TimeProvider.System);
        var say = scenario.GetProperty("setup").GetProperty("say");

        NostrEvent wrap;
        IReadOnlyList<IReadOnlyList<string>> tags;
        if (row.Text("kind") == "chat")
        {
            var ext = Split(say.Text("target")).Ext;
            var draft = WrapDrafts.Chat(say.Text("text"), new SendRoute(ext, As(say)));
            tags = draft.Tags;
            wrap = GiftWrapper.Build(draft, secret, row.Text("recipientPub"), false, seeds);
            Assert.Equal(row.Text("content"), draft.Content);
        }
        else
        {
            var group = scenario.GetProperty("setup").GetProperty("group");
            var others = group
                .GetProperty("members")
                .EnumerateArray()
                .Select(member => PubOf(scenario, member.GetString()!))
                .ToList();
            var draft = WrapDrafts.Room(
                say.Text("text"),
                others,
                group.TryGetProperty("subject", out var subject) && subject.ValueKind == JsonValueKind.String
                    ? subject.GetString()!
                    : "",
                group.Text("handle")[1..],
                As(say)
            );
            tags = draft.Tags;
            var rumor = wrapper.Rumor(draft, secret, row.GetProperty("rumorAt").GetInt64());
            Assert.Equal(row.Text("rumorId"), rumor.Id);
            wrap = GiftWrapper.Envelop(rumor, secret, row.Text("recipientPub"), false, seeds);
        }

        WrapFixtures.AssertTags(WrapFixtures.Tags(row.GetProperty("draftTags")), tags);
        Assert.Equal(row.Text("wrapJson"), NostrJson.Serialize(wrap));
    }

    private static JsonElement Scenario(string name)
    {
        using var document = PhoneFixtures.Load(SendFixtures.Say);
        return document
            .RootElement.GetProperty("rows")
            .EnumerateArray()
            .Single(row => row.Text("name") == name)
            .Clone();
    }

    private static string PubOf(JsonElement scenario, string handle) =>
        Convert.ToHexStringLower(
            Schnorr.GetPublicKey(
                Convert.FromHexString(
                    scenario
                        .GetProperty("setup")
                        .GetProperty("contacts")
                        .EnumerateArray()
                        .Single(contact => contact.Text("handle") == handle)
                        .Text("secret")
                )
            )
        );

    private static (string Target, string? Ext) Split(string value)
    {
        var slash = value.IndexOf('/', StringComparison.Ordinal);
        return slash < 0 ? (value, null) : (value[..slash], value[(slash + 1)..]);
    }

    private static string? As(JsonElement say) =>
        say.TryGetProperty("as", out var value) ? value.GetString() : null;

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
