using System.Buffers;
using System.Text.Json;
using Dg.Phone.Crypto;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Direct;

internal static class LinkFrame
{
    private const int EventIdLength = Schnorr.MessageSize * 2;

    /// <summary>Reads an EVENT with no subscription id, or an OK. Every other frame is refused.</summary>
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
                return TryReadEvent(ref reader, out frame);
            return reader.ValueTextEquals("OK"u8) && TryReadOk(ref reader, out frame);
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException)
        {
            frame = default;
            return false;
        }
    }

    public static byte[] Ok(string id, PublishAck ack)
    {
        var buffer = new ArrayBufferWriter<byte>(128);
        using (var writer = new Utf8JsonWriter(buffer))
        {
            writer.WriteStartArray();
            writer.WriteStringValue("OK"u8);
            writer.WriteStringValue(id);
            writer.WriteBooleanValue(ack.Accepted);
            writer.WriteStringValue(ack.Reason);
            writer.WriteEndArray();
        }
        return buffer.WrittenSpan.ToArray();
    }

    private static bool TryReadEvent(ref Utf8JsonReader reader, out RelayFrame frame)
    {
        frame = default;
        if (!reader.Read() || reader.TokenType != JsonTokenType.StartObject)
            return false;
        var value = JsonSerializer.Deserialize(ref reader, NostrJsonContext.Default.NostrEvent);
        if (value is not { Id: { Length: EventIdLength } id } || !IsAtEnd(ref reader))
            return false;
        frame = new RelayFrame(FrameKind.Event, id, value, false, "");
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
        if (!reader.Read() || reader.TokenType != JsonTokenType.String)
            return false;
        var reason = reader.GetString()!;
        if (!IsAtEnd(ref reader))
            return false;
        frame = new RelayFrame(FrameKind.Ok, id, null, accepted, reason);
        return true;
    }

    private static bool IsAtEnd(ref Utf8JsonReader reader) =>
        reader.Read() && reader.TokenType == JsonTokenType.EndArray && !reader.Read();
}
