using System.Text.Json;
using Dg.Phone.Nostr;
using Dg.Phone.Tests.Nostr;

namespace Dg.Phone.Tests.Direct.Offer;

internal static class DirectFixtures
{
    public const string File = "direct/offer.json";

    public static TheoryData<string> WrapNames(params string[] only) => Names("wraps", only);

    public static TheoryData<string> RefusedNames() => Names("refused", []);

    public static JsonElement Wrap(string name) => PhoneFixtures.Row(File, "wraps", name);

    public static JsonElement Refused(string name) => PhoneFixtures.Row(File, "refused", name);

    public static string Body(string name) => Wrap(name).Text("body");

    public static long BaseAt()
    {
        using var document = PhoneFixtures.Load(File);
        return document.RootElement.GetProperty("baseAt").GetInt64();
    }

    public static string Top(string property)
    {
        using var document = PhoneFixtures.Load(File);
        return document.RootElement.Text(property);
    }

    public static TheoryData<string> FilteredNames() => Names("filtered", []);

    public static JsonElement Filtered(string name) => PhoneFixtures.Row(File, "filtered", name);

    public static KeyEntry RecipientKey()
    {
        using var document = PhoneFixtures.Load(File);
        var key = document.RootElement.GetProperty("recipient");
        return new KeyEntry(key.Text("id"), key.Text("publicKey"), key.Bytes("secretKey"));
    }

    public static NostrEvent WrapEvent(string name) =>
        WrapFixtures.Event(Wrap(name).GetProperty("wrapJson").GetString() is { } json
            ? JsonDocument.Parse(json).RootElement
            : throw new InvalidOperationException(name));

    public static long RumorAt(string name) => Wrap(name).GetProperty("seeds").GetProperty("rumorAt").GetInt64();

    public static WrapSeeds Seeds(string name)
    {
        var seeds = Wrap(name).GetProperty("seeds");
        return new WrapSeeds(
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

    private static TheoryData<string> Names(string array, string[] only)
    {
        var all = PhoneFixtures.RowNames(File, array);
        if (only.Length == 0)
            return all;
        var names = new TheoryData<string>();
        foreach (var name in only)
            names.Add(name);
        return names;
    }
}
