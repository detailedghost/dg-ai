namespace Dg.Phone.Tests.Crypto;

public sealed class EventIdTests
{
    [Fact]
    public void Compute_FixtureEvents_MatchNostrToolsAndVerifySignature()
    {
        using var document = PhoneFixtures.Load("nip44/events.json");
        foreach (var row in document.RootElement.GetProperty("events").EnumerateArray())
        {
            var tags = row.GetProperty("tags")
                .EnumerateArray()
                .Select(tag =>
                    (IReadOnlyList<string>)
                        tag.EnumerateArray().Select(item => item.GetString()!).ToArray()
                )
                .ToArray();

            var id = EventId.Compute(
                row.Text("pubkey"),
                row.GetProperty("created_at").GetInt64(),
                row.GetProperty("kind").GetInt32(),
                tags,
                row.Text("content")
            );

            Assert.Equal(row.Text("id"), id);
            Assert.True(
                Schnorr.Verify(
                    Convert.FromHexString(row.Text("sig")),
                    Convert.FromHexString(id),
                    row.Bytes("pubkey")
                )
            );
        }
    }

    [Theory]
    [InlineData("\u2028\u2029", "\"\u2028\u2029\"")]
    [InlineData("a\"b\\c", "\"a\\\"b\\\\c\"")]
    [InlineData("\b\f\n\r\t", "\"\\b\\f\\n\\r\\t\"")]
    [InlineData("\u0000\u001f\u007f", "\"\\u0000\\u001f\u007f\"")]
    [InlineData("<&'>/", "\"<&'>/\"")]
    [InlineData("\ud83d\udca9", "\"\ud83d\udca9\"")]
    public void Serialize_Content_EscapesLikeJsonStringify(string content, string expectedLiteral)
    {
        var json = EventId.Serialize("ab", 5, 1, [], content);

        Assert.Equal($"[0,\"ab\",5,1,[],{expectedLiteral}]", json);
    }

    [Fact]
    public void Serialize_LoneSurrogates_EscapedLikeWellFormedJsonStringify()
    {
        var json = EventId.Serialize("ab", 5, 1, [], new string(['\ud800', 'x', '\udc00']));

        Assert.Equal("[0,\"ab\",5,1,[],\"\\ud800x\\udc00\"]", json);
    }

    [Fact]
    public void Serialize_TagsAndEmptyTag_UsesCompactArrays()
    {
        IReadOnlyList<IReadOnlyList<string>> tags =
        [
            ["p", "x"],
            [],
        ];

        Assert.Equal(
            "[0,\"k\",1,2,[[\"p\",\"x\"],[]],\"c\"]",
            EventId.Serialize("k", 1, 2, tags, "c")
        );
    }
}
