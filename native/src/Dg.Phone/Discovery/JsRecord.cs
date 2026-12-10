using System.Text;
using System.Text.Json;

namespace Dg.Phone.Discovery;

internal sealed class JsRecord
{
    private static readonly UTF8Encoding Utf8 = new(false, false);
    private static readonly JsonDocumentOptions Options = new() { MaxDepth = 10_000 };

    private readonly Dictionary<string, JsonElement> _fields;
    private readonly JsonDocument _document;

    private JsRecord(JsonDocument document, Dictionary<string, JsonElement> fields)
    {
        _document = document;
        _fields = fields;
    }

    public static string Decode(byte[] bytes) => Utf8.GetString(bytes);

    public static JsRecord? Parse(string text)
    {
        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(text, Options);
        }
        catch (Exception e) when (e is JsonException or ArgumentException)
        {
            return null;
        }
        if (document.RootElement.ValueKind != JsonValueKind.Object)
        {
            document.Dispose();
            return null;
        }
        Dictionary<string, JsonElement> fields = new(StringComparer.Ordinal);
        foreach (var property in document.RootElement.EnumerateObject())
            fields[property.Name] = property.Value;
        return new JsRecord(document, fields);
    }

    public void Dispose() => _document.Dispose();

    public JsonElement Get(string key) =>
        _fields.TryGetValue(key, out var value) ? value : default;

    public string? Trimmed(string key) =>
        _fields.TryGetValue(key, out var value) && value.ValueKind == JsonValueKind.String
            ? JsText.TrimmedOrNull(value.GetString())
            : null;

    public string? FirstString(params ReadOnlySpan<string> keys)
    {
        foreach (var key in keys)
        {
            if (Trimmed(key) is { } value)
                return value;
        }
        return null;
    }

    public long? Activity()
    {
        return SessionNames.LatestTime(
            Seconds("updatedAt"),
            SessionNames.LatestTime(Seconds("updated_at"), Seconds("lastActivity"))
        );
    }

    public long? Seconds(string key) =>
        _fields.TryGetValue(key, out var value)
            ? SessionNames.ActivitySeconds(value, TimeZoneInfo.Local)
            : null;

    public bool AnyIdEquals(string? sessionId) =>
        sessionId is not null
        && (Trimmed("id") == sessionId || Trimmed("sessionId") == sessionId || Trimmed("session_id") == sessionId);
}
