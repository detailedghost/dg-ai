using Dg.Core.Json;

namespace Dg.Daemon.Wire;

internal static class WireCheck
{
    public static JsValue? Get(JsValue record, string name) => record.TryGetProperty(name, out var value) ? value : null;

    public static bool Has(JsValue record, string name) => record.TryGetProperty(name, out _);

    public static bool IsRecord(JsValue? value) => value is { Kind: JsKind.Object };

    public static string? Record(JsValue? value, string path) => IsRecord(value) ? null : $"{path} must be an object";

    public static string? Text(JsValue? value, string path, bool nonEmpty = false)
    {
        if (value is { Kind: JsKind.String })
        {
            var text = value.AsString();
            if (JsText.IsWellFormed(text) && (!nonEmpty || !JsText.IsBlank(text)))
                return null;
        }
        return nonEmpty ? $"{path} must be a non-empty string" : $"{path} must be string";
    }

    public static string? TextMax(JsValue? value, string path, int maxLength, bool nonEmpty = false)
    {
        if (Text(value, path, nonEmpty) is { } error)
            return error;
        return value!.AsString().Length > maxLength ? $"{path} must be at most {maxLength} characters" : null;
    }

    public static string? Number(JsValue? value, string path) =>
        value is { Kind: JsKind.Number } && double.IsFinite(value.AsNumber()) ? null : $"{path} must be a finite number";

    public static string? Bool(JsValue? value, string path) =>
        value is { Kind: JsKind.Boolean } ? null : $"{path} must be a boolean";

    public static string? OneOf(JsValue? value, string path, IReadOnlyList<string> allowed)
    {
        if (value is { Kind: JsKind.String })
        {
            var text = value.AsString();
            for (var i = 0; i < allowed.Count; i++)
            {
                if (string.Equals(allowed[i], text, StringComparison.Ordinal))
                    return null;
            }
        }
        return $"{path} must be {Quoted(allowed)}";
    }

    public static string? OneOf(scoped PwExtField value, string path, IReadOnlyList<string> allowed)
    {
        for (var i = 0; i < allowed.Count; i++)
        {
            if (value.Is(allowed[i]))
                return null;
        }
        return $"{path} must be {Quoted(allowed)}";
    }

    private static string Quoted(IReadOnlyList<string> allowed)
    {
        if (allowed.Count == 0)
            return string.Empty;
        if (allowed.Count == 1)
            return $"\"{allowed[0]}\"";
        if (allowed.Count == 2)
            return $"\"{allowed[0]}\" or \"{allowed[1]}\"";
        var parts = new string[allowed.Count];
        for (var i = 0; i < parts.Length; i++)
            parts[i] = $"\"{allowed[i]}\"";
        return $"{string.Join(", ", parts, 0, parts.Length - 1)}, or {parts[^1]}";
    }
}
