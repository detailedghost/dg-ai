using Dg.Core.Json;

namespace Dg.Daemon.Tests.Rig;

internal static class FixtureJson
{
    public static JsValue Load(params string[] relative) =>
        JsJson.Parse(File.ReadAllBytes(RepoPaths.Combine(["pkg", "common", "fixtures", "daemon", .. relative])));

    public static IEnumerable<string> Names(string folder) =>
        Directory
            .GetFiles(RepoPaths.Combine("pkg", "common", "fixtures", "daemon", folder), "*.json")
            .Select(Path.GetFileNameWithoutExtension)
            .Order(StringComparer.Ordinal)!;

    public static JsValue At(this JsValue value, string name) =>
        value.TryGetProperty(name, out var found) && found is not null
            ? found
            : throw new InvalidOperationException($"the fixture has no \"{name}\"");

    public static bool Has(this JsValue value, string name) =>
        value.TryGetProperty(name, out var found) && found is { Kind: not JsKind.Null };

    public static string Text(this JsValue value, string name) => value.At(name).AsString();

    public static string? TextOrNull(this JsValue value, string name) =>
        value.Has(name) ? value.At(name).AsString() : null;

    public static long Long(this JsValue value, string name) => (long)value.At(name).AsNumber();

    public static long? LongOrNull(this JsValue value, string name) => value.Has(name) ? value.Long(name) : null;

    public static bool Flag(this JsValue value, string name) => value.At(name).AsBoolean();

    public static byte[] Bytes(this JsValue value, string name) => Convert.FromBase64String(value.Text(name));

    public static IReadOnlyList<JsValue> List(this JsValue value, string name) => value.At(name).Items;
}
