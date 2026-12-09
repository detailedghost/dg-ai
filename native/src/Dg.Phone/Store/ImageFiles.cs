using System.Text.Json;
using System.Text.RegularExpressions;

namespace Dg.Phone.Store;

internal readonly record struct ImageFileRef(string Sha256, string Type, long Size, string Name);

internal static partial class ImageFiles
{
    private const long MaxSafeInteger = 9_007_199_254_740_991;

    [GeneratedRegex(@"^[0-9a-f]{64}\.(?:png|jpg|webp)\z")]
    public static partial Regex NamePattern();

    [GeneratedRegex(@"^[0-9a-f]{32}\z")]
    public static partial Regex VaultIdPattern();

    [GeneratedRegex(@"^[0-9a-f]{32}\.view\.(?:png|jpg|webp)\z")]
    public static partial Regex VaultViewPattern();

    public static string? NameOf(string? fileJson) => Read(fileJson)?.Name;

    public static ImageFileRef? Read(string? fileJson)
    {
        if (fileJson is null)
            return null;
        try
        {
            using var document = JsonDocument.Parse(fileJson);
            var root = document.RootElement;
            if (
                root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("sha256", out var sha)
                || sha.ValueKind != JsonValueKind.String
                || !root.TryGetProperty("type", out var type)
                || type.ValueKind != JsonValueKind.String
                || ExtensionOf(type.GetString()) is not { } extension
                || !root.TryGetProperty("size", out var size)
                || size.ValueKind != JsonValueKind.Number
                || !IsSafeInteger(size.GetDouble())
            )
                return null;
            var name = $"{sha.GetString()}.{extension}";
            return NamePattern().IsMatch(name)
                ? new ImageFileRef(sha.GetString()!, type.GetString()!, (long)size.GetDouble(), name)
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public static string? NameFor(string sha256, string? type) =>
        ExtensionOf(type) is { } extension && NamePattern().IsMatch($"{sha256}.{extension}")
            ? $"{sha256}.{extension}"
            : null;

    private static string? ExtensionOf(string? type) =>
        type switch
        {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            _ => null,
        };

    private static bool IsSafeInteger(double value) =>
        double.IsFinite(value) && Math.Floor(value) == value && Math.Abs(value) <= MaxSafeInteger;
}
