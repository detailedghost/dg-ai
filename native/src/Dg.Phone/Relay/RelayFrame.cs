using System.Buffers;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

internal enum FrameKind
{
    Unknown,
    Event,
    Eose,
    Ok,
    Closed,
}

internal readonly record struct RelayFrame(
    FrameKind Kind,
    string Id,
    NostrEvent? Event,
    bool Accepted,
    string Reason
)
{
    private const string UndecodableReason = "�";

    private static readonly JsonWriterOptions WriterOptions = new()
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    public static readonly RelayFilter PingFilter = new()
    {
        Ids = [new string('a', 64)],
        Limit = 1,
    };

    public static bool TryParse(ReadOnlySpan<byte> json, out RelayFrame frame)
    {
        frame = default;
        var reader = new Utf8JsonReader(json);
        try
        {
            if (!reader.Read() || reader.TokenType != JsonTokenType.StartArray)
                return false;
            if (!reader.Read() || reader.TokenType != JsonTokenType.String)
                return false;
            if (reader.ValueTextEquals("EVENT"u8))
                return TryReadEvent(json, ref reader, out frame);
            if (reader.ValueTextEquals("EOSE"u8))
                return TryReadId(ref reader, FrameKind.Eose, out frame);
            if (reader.ValueTextEquals("OK"u8))
                return TryReadOk(ref reader, out frame);
            if (reader.ValueTextEquals("CLOSED"u8))
                return TryReadClosed(ref reader, out frame);
            frame = new RelayFrame(FrameKind.Unknown, "", null, false, "");
            return true;
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException)
        {
            frame = default;
            return false;
        }
    }

    public static byte[] Req(string subId, RelayFilter filter)
    {
        var buffer = new ArrayBufferWriter<byte>(160);
        using (var writer = new Utf8JsonWriter(buffer, WriterOptions))
        {
            writer.WriteStartArray();
            writer.WriteStringValue("REQ"u8);
            writer.WriteStringValue(subId);
            filter.Write(writer);
            writer.WriteEndArray();
        }
        return buffer.WrittenSpan.ToArray();
    }

    public static byte[] Close(string subId)
    {
        var buffer = new ArrayBufferWriter<byte>(64);
        using (var writer = new Utf8JsonWriter(buffer, WriterOptions))
        {
            writer.WriteStartArray();
            writer.WriteStringValue("CLOSE"u8);
            writer.WriteStringValue(subId);
            writer.WriteEndArray();
        }
        return buffer.WrittenSpan.ToArray();
    }

    public static byte[] Publish(NostrEvent value) =>
        Encoding.UTF8.GetBytes($"[\"EVENT\",{NostrJson.Serialize(value)}]");

    private static bool TryReadEvent(
        ReadOnlySpan<byte> json,
        ref Utf8JsonReader reader,
        out RelayFrame frame
    )
    {
        frame = default;
        if (!reader.Read() || reader.TokenType != JsonTokenType.String)
            return false;
        var id = reader.GetString()!;
        if (!reader.Read() || reader.TokenType != JsonTokenType.StartObject)
            return false;
        var start = (int)reader.TokenStartIndex;
        reader.Skip();
        var value = JsonSerializer.Deserialize(
            json[start..(int)reader.BytesConsumed],
            NostrJsonContext.Default.NostrEvent
        );
        if (value is null)
            return false;
        frame = new RelayFrame(FrameKind.Event, id, value, false, "");
        return true;
    }

    private static bool TryReadId(ref Utf8JsonReader reader, FrameKind kind, out RelayFrame frame)
    {
        frame = default;
        if (!reader.Read() || reader.TokenType != JsonTokenType.String)
            return false;
        frame = new RelayFrame(kind, reader.GetString()!, null, false, "");
        return true;
    }

    private static bool TryReadOk(ref Utf8JsonReader reader, out RelayFrame frame)
    {
        frame = default;
        if (!reader.Read() || reader.TokenType != JsonTokenType.String)
            return false;
        var id = reader.GetString()!;
        if (!reader.Read() || reader.TokenType is not (JsonTokenType.True or JsonTokenType.False))
            return false;
        var accepted = reader.TokenType == JsonTokenType.True;
        frame = new RelayFrame(FrameKind.Ok, id, null, accepted, ReadReason(ref reader));
        return true;
    }

    private static bool TryReadClosed(ref Utf8JsonReader reader, out RelayFrame frame)
    {
        frame = default;
        if (!reader.Read() || reader.TokenType != JsonTokenType.String)
            return false;
        var id = reader.GetString()!;
        frame = new RelayFrame(FrameKind.Closed, id, null, false, ReadReason(ref reader));
        return true;
    }

    private static string ReadReason(ref Utf8JsonReader reader)
    {
        if (!reader.Read() || reader.TokenType != JsonTokenType.String)
            return "";
        try
        {
            return reader.GetString()!;
        }
        catch (InvalidOperationException)
        {
            return UndecodableReason;
        }
    }
}
