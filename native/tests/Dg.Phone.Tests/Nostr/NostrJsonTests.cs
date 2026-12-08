using Dg.Phone.Crypto;
using Dg.Phone.Nostr;

namespace Dg.Phone.Tests.Nostr;

public sealed class NostrJsonTests
{
    private const string Pub = "1111111111111111111111111111111111111111111111111111111111111111";

    private static NostrEvent Sample(string content = "hi") =>
        new()
        {
            Id = "cd",
            Pubkey = "ab",
            CreatedAt = 5,
            Kind = 14,
            Tags = [["p", "x"]],
            Content = content,
            Sig = "ef",
        };

    [Fact]
    public void Serialize_Event_UsesNostrToolsKeyOrder()
    {
        var json = NostrJson.Serialize(Sample());

        Assert.Equal(
            """{"kind":14,"content":"hi","created_at":5,"tags":[["p","x"]],"pubkey":"ab","id":"cd","sig":"ef"}""",
            json
        );
    }

    [Fact]
    public void Serialize_EventWithoutIdAndSig_OmitsBoth()
    {
        var json = NostrJson.Serialize(Sample() with { Id = null, Sig = null });

        Assert.Equal(
            """{"kind":14,"content":"hi","created_at":5,"tags":[["p","x"]],"pubkey":"ab"}""",
            json
        );
    }

    [Fact]
    public void SerializeRumor_UsesNostrToolsRumorKeyOrderAndNeverWritesSig()
    {
        var json = NostrJson.SerializeRumor(Sample());

        Assert.Equal(
            """{"created_at":5,"content":"hi","tags":[["p","x"]],"kind":14,"pubkey":"ab","id":"cd"}""",
            json
        );
    }

    [Theory]
    [InlineData("a\"b\\c", "\"a\\\"b\\\\c\"")]
    [InlineData("\n\t\u0001", "\"\\n\\t\\u0001\"")]
    [InlineData("<&'>/\u007f\u2028", "\"<&'>/\u007f\u2028\"")]
    [InlineData("\ud83d\udca9é", "\"\ud83d\udca9é\"")]
    public void Serialize_Content_EscapesLikeJsonStringify(string content, string literal)
    {
        var json = NostrJson.Serialize(Sample(content) with { Id = null, Sig = null });

        Assert.Contains($"\"content\":{literal},", json);
    }

    [Fact]
    public void Serialize_LoneSurrogate_EscapesLikeWellFormedJsonStringify()
    {
        var json = NostrJson.Serialize(Sample("a\ud800b") with { Id = null, Sig = null });

        Assert.Contains("\"content\":\"a\\ud800b\",", json);
    }

    [Fact]
    public void TryParse_NostrToolsEvents_ReadEveryFieldAndKeepTheId()
    {
        using var document = PhoneFixtures.Load("nip44/events.json");
        foreach (var row in document.RootElement.GetProperty("events").EnumerateArray())
        {
            var parsed = Read(row.GetRawText());

            Assert.Equal(row.Text("id"), parsed.Id);
            Assert.Equal(row.Text("sig"), parsed.Sig);
            Assert.Equal(row.Text("pubkey"), parsed.Pubkey);
            Assert.Equal(row.Text("content"), parsed.Content);
            Assert.Equal(row.GetProperty("kind").GetInt32(), parsed.Kind);
            Assert.Equal(row.GetProperty("created_at").GetInt64(), parsed.CreatedAt);
            Assert.Equal(
                row.Text("id"),
                EventId.Compute(
                    parsed.Pubkey,
                    parsed.CreatedAt,
                    parsed.Kind,
                    parsed.Tags,
                    parsed.Content
                )
            );
        }
    }

    [Fact]
    public void TryParse_SerializedEvent_ReadsBackTheSameEvent()
    {
        var original = Sample("round\ntrip");

        var parsed = Read(NostrJson.Serialize(original));

        Assert.Equal(original.Content, parsed.Content);
        Assert.Equal(original.Id, parsed.Id);
        Assert.Equal(original.Sig, parsed.Sig);
        Assert.Equal(original.Kind, parsed.Kind);
        Assert.Equal(original.CreatedAt, parsed.CreatedAt);
        Assert.Equal(original.Tags.Count, parsed.Tags.Count);
        Assert.Equal(original.Tags[0], parsed.Tags[0]);
    }

    [Theory]
    [InlineData("13.0", "1800000000", 13, 1800000000L)]
    [InlineData("13", "1.8e9", 13, 1800000000L)]
    [InlineData("1.4e1", "1800000000.0", 14, 1800000000L)]
    [InlineData("-0", "-0", 0, 0L)]
    public void TryParse_IntegralNumberForms_AreReadLikeJsonParse(
        string kind,
        string createdAt,
        int expectedKind,
        long expectedCreatedAt
    )
    {
        var json = Event(kind: kind, createdAt: createdAt);

        var parsed = Read(json);

        Assert.Equal(expectedKind, parsed.Kind);
        Assert.Equal(expectedCreatedAt, parsed.CreatedAt);
    }

    [Theory]
    [InlineData("null")]
    [InlineData("[]")]
    [InlineData("\"x\"")]
    [InlineData("42")]
    [InlineData("{}")]
    [InlineData("{\"kind\":")]
    [InlineData("not json")]
    [InlineData("")]
    public void TryParse_NotAnEventObject_ReturnsFalse(string json)
    {
        Assert.False(NostrJson.TryParse(json, out _));
    }

    [Theory]
    [InlineData("kind", "1.5")]
    [InlineData("kind", "\"14\"")]
    [InlineData("kind", "null")]
    [InlineData("kind", "1e400")]
    [InlineData("created_at", "1.5")]
    [InlineData("created_at", "\"5\"")]
    [InlineData("created_at", "1e30")]
    [InlineData("content", "null")]
    [InlineData("content", "5")]
    [InlineData("pubkey", "null")]
    [InlineData("pubkey", "5")]
    [InlineData("tags", "null")]
    [InlineData("tags", "{}")]
    [InlineData("tags", "[\"p\"]")]
    [InlineData("tags", "[[1]]")]
    [InlineData("tags", "[[null]]")]
    [InlineData("tags", "[[[\"p\"]]]")]
    [InlineData("content", "\"\\ud800\"")]
    public void TryParse_FieldOfTheWrongShape_ReturnsFalse(string field, string value)
    {
        var json = Event(
            kind: field == "kind" ? value : "14",
            createdAt: field == "created_at" ? value : "5",
            content: field == "content" ? value : "\"hi\"",
            pubkey: field == "pubkey" ? value : $"\"{Pub}\"",
            tags: field == "tags" ? value : "[[\"p\",\"x\"]]"
        );

        Assert.False(NostrJson.TryParse(json, out _));
    }

    [Theory]
    [InlineData("kind")]
    [InlineData("created_at")]
    [InlineData("content")]
    [InlineData("pubkey")]
    [InlineData("tags")]
    public void TryParse_MissingRequiredField_ReturnsFalse(string field)
    {
        var json = Event(omit: field);

        Assert.False(NostrJson.TryParse(json, out _));
    }

    [Fact]
    public void TryParse_MissingId_ReadsNullIdAndKeepsSig()
    {
        var parsed = Read(Event(omit: "id"));

        Assert.Null(parsed.Id);
        Assert.Equal("ef", parsed.Sig);
    }

    [Fact]
    public void TryParse_MissingSig_ReadsNullSigAndKeepsId()
    {
        var parsed = Read(Event(omit: "sig"));

        Assert.Null(parsed.Sig);
        Assert.Equal("cd", parsed.Id);
    }

    [Fact]
    public void TryParse_NonStringId_ReadsNullId()
    {
        Assert.Null(Read(Event(overrides: "\"id\":5")).Id);
    }

    [Fact]
    public void TryParse_NonStringSig_ReadsNullSig()
    {
        Assert.Null(Read(Event(overrides: "\"sig\":{\"a\":[1]}")).Sig);
    }

    [Fact]
    public void TryParse_ExtraPropertiesAndDuplicateKeys_IgnoresExtrasAndTakesTheLastValue()
    {
        var json = Event(overrides: "\"extra\":{\"a\":[1,2,{\"b\":null}]},\"content\":\"last\"");

        var parsed = Read(json);

        Assert.Equal("last", parsed.Content);
    }

    private static NostrEvent Read(string json) =>
        NostrJson.TryParse(json, out var parsed)
            ? parsed
            : throw new Xunit.Sdk.XunitException($"not an event: {json}");

    private static string Event(
        string kind = "14",
        string createdAt = "5",
        string content = "\"hi\"",
        string? pubkey = null,
        string tags = "[[\"p\",\"x\"]]",
        string? omit = null,
        string? overrides = null
    )
    {
        var fields = new List<(string Name, string Json)>
        {
            ("id", "\"cd\""),
            ("kind", kind),
            ("created_at", createdAt),
            ("content", content),
            ("pubkey", pubkey ?? $"\"{Pub}\""),
            ("tags", tags),
            ("sig", "\"ef\""),
        };
        var body = string.Join(
            ",",
            fields.Where(f => f.Name != omit).Select(f => $"\"{f.Name}\":{f.Json}")
        );
        return overrides is null ? $"{{{body}}}" : $"{{{body},{overrides}}}";
    }
}
