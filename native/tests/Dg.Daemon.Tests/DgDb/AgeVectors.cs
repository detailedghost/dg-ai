using System.Text.Json;
using Dg.Core.Credentials;

namespace Dg.Daemon.Tests.DgDb;

internal sealed record AgeVector(string Name, string SeedHex, byte[] File, byte[]? Plain, string? Error, string? DekError);

internal static class AgeVectors
{
    public const string IdentityHrp = "age-secret-key-pq-";

    private static readonly JsonElement Root = Load();

    public static IReadOnlyList<AgeVector> All { get; } = Root.GetProperty("vectors").EnumerateArray().Select(Parse).ToArray();

    public static IReadOnlyDictionary<string, string> Texts { get; } =
        Root.GetProperty("texts").EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetString()!, StringComparer.Ordinal);

    public static byte[] TestOnlyKey { get; } = Convert.FromHexString(Root.GetProperty("testOnlyKeyHex").GetString()!);

    public static string Seed(string letter) => Root.GetProperty("testOnlySeeds").GetProperty(letter).GetString()!;

    public static AgeVector Get(string name) => All.Single(vector => vector.Name == name);

    public static TheoryData<string> Names() => new(All.Select(vector => vector.Name));

    public static string IdentityLine(string seedHex) =>
        Bech32.Encode32(IdentityHrp, Convert.FromHexString(seedHex)).ToUpperInvariant();

    public static string IdentityFor(AgeVector vector)
    {
        var line = IdentityLine(vector.SeedHex);
        if (!vector.Name.StartsWith("bad-checksum", StringComparison.Ordinal))
            return line;
        return line[..^1] + (line[^1] == 'Q' ? 'P' : 'Q');
    }

    private static AgeVector Parse(JsonElement element) =>
        new(
            element.GetProperty("name").GetString()!,
            element.GetProperty("seed").GetString()!,
            Convert.FromHexString(element.GetProperty("fileHex").GetString()!),
            element.TryGetProperty("plainHex", out var plain) ? Convert.FromHexString(plain.GetString()!) : null,
            element.TryGetProperty("error", out var error) ? error.GetString() : null,
            element.TryGetProperty("dekError", out var dek) ? dek.GetString() : null
        );

    private static JsonElement Load() =>
        JsonDocument.Parse(File.ReadAllBytes(RepoPaths.Combine("pkg", "common", "fixtures", "dgdb", "age.json"))).RootElement.Clone();
}
