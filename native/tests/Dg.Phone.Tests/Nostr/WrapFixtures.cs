using System.Text.Json;
using Dg.Phone.Nostr;

namespace Dg.Phone.Tests.Nostr;

internal static class WrapFixtures
{
    public const string UnwrapFile = "wraps/unwrap.json";
    public const string BuildFile = "wraps/build.json";

    public static IReadOnlyList<KeyEntry> Keys()
    {
        using var document = PhoneFixtures.Load(UnwrapFile);
        return document
            .RootElement.GetProperty("keys")
            .EnumerateArray()
            .Select(key => new KeyEntry(
                key.Text("id"),
                key.Text("publicKey"),
                key.Bytes("secretKey")
            ))
            .ToArray();
    }

    public static NostrEvent Event(JsonElement element) =>
        NostrJson.TryParse(element.GetRawText(), out var parsed)
            ? parsed
            : throw new Xunit.Sdk.XunitException($"not an event: {element.GetRawText()}");

    public static IReadOnlyList<IReadOnlyList<string>> Tags(JsonElement tags) =>
        tags.EnumerateArray()
            .Select(tag =>
                (IReadOnlyList<string>)
                    tag.EnumerateArray().Select(item => item.GetString()!).ToArray()
            )
            .ToArray();

    public static void AssertRumor(JsonElement expected, NostrEvent? actual)
    {
        Assert.NotNull(actual);
        Assert.Equal(expected.Text("pubkey"), actual.Pubkey);
        Assert.Equal(expected.GetProperty("created_at").GetInt64(), actual.CreatedAt);
        Assert.Equal(expected.GetProperty("kind").GetInt32(), actual.Kind);
        Assert.Equal(expected.Text("content"), actual.Content);
        Assert.Equal(expected.TryGetProperty("id", out var id) ? id.GetString() : null, actual.Id);
        AssertTags(Tags(expected.GetProperty("tags")), actual.Tags);
    }

    public static void AssertTags(
        IReadOnlyList<IReadOnlyList<string>> expected,
        IReadOnlyList<IReadOnlyList<string>> actual
    )
    {
        Assert.Equal(expected.Count, actual.Count);
        for (var i = 0; i < expected.Count; i++)
            Assert.Equal(expected[i], actual[i]);
    }
}
