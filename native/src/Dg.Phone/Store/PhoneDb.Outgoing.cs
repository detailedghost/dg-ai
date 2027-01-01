using System.Runtime.CompilerServices;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace Dg.Phone.Store;

public sealed partial class PhoneDb
{
    private const string InboxRelaysSetting = "inbox_relays";

    [MethodImpl(MethodImplOptions.Synchronized)]
    public IReadOnlyList<string>? ReadInboxRelayCache(string pubkey, long now, long ttlSeconds)
    {
        ArgumentNullException.ThrowIfNull(pubkey);
        if (GetJson(InboxRelaysSetting) is not { } json)
            return null;
        try
        {
            using var document = JsonDocument.Parse(json);
            if (
                document.RootElement.ValueKind != JsonValueKind.Object
                || !document.RootElement.TryGetProperty(pubkey, out var entry)
                || entry.ValueKind != JsonValueKind.Object
                || !entry.TryGetProperty("relays", out var relays)
                || relays.ValueKind != JsonValueKind.Array
            )
                return null;
            if (entry.TryGetProperty("at", out var at) && Coerce(at) is { } stamp && now - stamp >= ttlSeconds)
                return null;
            List<string> found = [];
            foreach (var relay in relays.EnumerateArray())
            {
                if (relay.ValueKind == JsonValueKind.String)
                    found.Add(relay.GetString()!);
            }
            return found;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static double? Coerce(JsonElement at) =>
        at.ValueKind switch
        {
            JsonValueKind.Number => at.GetDouble(),
            JsonValueKind.Null or JsonValueKind.False => 0,
            JsonValueKind.True => 1,
            JsonValueKind.String => Receive.JsNumber.Parse(at.GetString()!) is var parsed && !double.IsNaN(parsed) ? parsed : null,
            _ => null,
        };

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void WriteInboxRelayCache(string pubkey, IReadOnlyList<string> relays, long now)
    {
        ArgumentNullException.ThrowIfNull(pubkey);
        ArgumentNullException.ThrowIfNull(relays);
        Transaction(() => SetJson(InboxRelaysSetting, MergeInboxRelays(GetJson(InboxRelaysSetting), pubkey, relays, now)));
    }

    private static string MergeInboxRelays(string? existing, string pubkey, IReadOnlyList<string> relays, long now)
    {
        using var stream = new MemoryStream();
        using (
            var writer = new Utf8JsonWriter(
                stream,
                new JsonWriterOptions { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }
            )
        )
        {
            writer.WriteStartObject();
            var replaced = false;
            if (OpenCache(existing) is { } document)
            {
                using (document)
                {
                    foreach (var property in document.RootElement.EnumerateObject())
                    {
                        writer.WritePropertyName(property.Name);
                        if (property.NameEquals(pubkey))
                        {
                            WriteEntry(writer, relays, now);
                            replaced = true;
                        }
                        else
                            writer.WriteRawValue(property.Value.GetRawText(), skipInputValidation: true);
                    }
                }
            }
            if (!replaced)
            {
                writer.WritePropertyName(pubkey);
                WriteEntry(writer, relays, now);
            }
            writer.WriteEndObject();
        }
        return System.Text.Encoding.UTF8.GetString(stream.ToArray());
    }

    private static JsonDocument? OpenCache(string? json)
    {
        if (json is null)
            return null;
        try
        {
            var document = JsonDocument.Parse(json);
            if (document.RootElement.ValueKind == JsonValueKind.Object)
                return document;
            document.Dispose();
        }
        catch (JsonException) { }
        return null;
    }

    private static void WriteEntry(Utf8JsonWriter writer, IReadOnlyList<string> relays, long now)
    {
        writer.WriteStartObject();
        writer.WriteStartArray("relays");
        foreach (var relay in relays)
            writer.WriteStringValue(relay);
        writer.WriteEndArray();
        writer.WriteNumber("at", now);
        writer.WriteEndObject();
    }
}
