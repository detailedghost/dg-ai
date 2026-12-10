using System.Text;
using System.Text.Json;

namespace Dg.Phone.Discovery;

internal readonly struct JsRecord : IDisposable
{
    private static readonly UTF8Encoding Utf8 = new(false, false);
    private static readonly JsonDocumentOptions Options = new() { MaxDepth = 10_000 };

    private readonly JsonElement _root;
    private readonly JsonDocument? _document;

    private JsRecord(JsonDocument document)
    {
        _document = document;
        _root = document.RootElement;
    }

    public static string Decode(ReadOnlySpan<byte> bytes) => Utf8.GetString(bytes);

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
        return new JsRecord(document);
    }

    public void Dispose() => _document?.Dispose();

    public JsonElement Get(string key)
    {
        JsonElement found = default;
        if (_document is null)
            return found;
        foreach (var property in _root.EnumerateObject())
        {
            try
            {
                if (property.NameEquals(key))
                    found = property.Value;
            }
            catch (InvalidOperationException) { }
        }
        return found;
    }

    public string? Trimmed(string key) =>
        JsText.TrimmedOrNull(JsText.Str(Get(key)));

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

    public long? Seconds(string key) => SessionNames.ActivitySeconds(Get(key), TimeZoneInfo.Local);

    public bool AnyIdEquals(string? sessionId) =>
        sessionId is not null
        && (Trimmed("id") == sessionId || Trimmed("sessionId") == sessionId || Trimmed("session_id") == sessionId);
}
