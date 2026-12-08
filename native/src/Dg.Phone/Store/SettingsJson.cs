using System.Globalization;
using System.Text;
using System.Text.Json;
using Dg.Phone.Crypto;

namespace Dg.Phone.Store;

internal static class SettingsJson
{
    public static string Quote(string value)
    {
        var builder = new StringBuilder(value.Length + 2);
        EventId.AppendString(builder, value);
        return builder.ToString();
    }

    public static string Number(long value) => value.ToString(CultureInfo.InvariantCulture);

    public static string Array(IReadOnlyList<string> values)
    {
        var builder = new StringBuilder("[");
        for (var i = 0; i < values.Count; i++)
        {
            if (i > 0)
                builder.Append(',');
            builder.Append(Quote(values[i]));
        }
        return builder.Append(']').ToString();
    }

    public static bool? ReadBool(string? json)
    {
        if (json is null)
            return null;
        using var document = JsonDocument.Parse(json);
        return document.RootElement.ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => null,
        };
    }

    public static long? ReadLong(string? json)
    {
        if (json is null)
            return null;
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        if (root.ValueKind != JsonValueKind.Number)
            return null;
        return root.TryGetInt64(out var whole) ? whole : (long)root.GetDouble();
    }

    public static double? ReadFiniteNumber(string? json)
    {
        if (json is null)
            return null;
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        return
            root.ValueKind == JsonValueKind.Number
            && root.TryGetDouble(out var number)
            && double.IsFinite(number)
            ? number
            : null;
    }

    public static string? ReadString(string? json)
    {
        if (json is null)
            return null;
        using var document = JsonDocument.Parse(json);
        return document.RootElement.ValueKind == JsonValueKind.String
            ? document.RootElement.GetString()
            : null;
    }

    public static List<string>? ReadStringArray(string? json)
    {
        if (json is null)
            return null;
        using var document = JsonDocument.Parse(json);
        if (document.RootElement.ValueKind != JsonValueKind.Array)
            return null;
        List<string> values = [];
        foreach (var element in document.RootElement.EnumerateArray())
        {
            if (element.ValueKind == JsonValueKind.String)
                values.Add(element.GetString()!);
        }
        return values;
    }
}
