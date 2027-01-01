using System.Text.Json;
using Dg.Phone.Crypto;
using Dg.Phone.Nostr;
using Dg.Phone.Tests.Nostr;

namespace Dg.Phone.Tests.Send;

internal static class SendFixtures
{
    public const string Canonical = "send/canonical.json";
    public const string Lookup = "send/lookup.json";
    public const string Publish = "send/publish.json";
    public const string Say = "send/say.json";
    public const string Wraps = "send/wraps.json";

    public static TheoryData<int> Indexes(string file, params string[] path)
    {
        using var document = PhoneFixtures.Load(file);
        var element = document.RootElement;
        foreach (var step in path)
            element = element.GetProperty(step);
        var data = new TheoryData<int>();
        for (var i = 0; i < element.GetArrayLength(); i++)
            data.Add(i);
        return data;
    }

    public static JsonElement At(string file, int index, params string[] path)
    {
        using var document = PhoneFixtures.Load(file);
        var element = document.RootElement;
        foreach (var step in path)
            element = element.GetProperty(step);
        return element[index].Clone();
    }

    public static List<string> Strings(JsonElement array) =>
        [.. array.EnumerateArray().Select(item => item.GetString()!)];

    public static NostrEvent Event(JsonElement element) => WrapFixtures.Event(element);

    public static NostrEvent InboxList(KeyEntry key, long at, params string[] relays)
    {
        IReadOnlyList<IReadOnlyList<string>> tags = [.. relays.Select(relay => (IReadOnlyList<string>)["relay", relay])];
        var id = EventId.Compute(key.Pub, at, 10050, tags, "");
        return new NostrEvent
        {
            Id = id,
            Pubkey = key.Pub,
            CreatedAt = at,
            Kind = 10050,
            Tags = tags,
            Content = "",
            Sig = Convert.ToHexStringLower(Schnorr.Sign(Convert.FromHexString(id), key.Secret)),
        };
    }
}
