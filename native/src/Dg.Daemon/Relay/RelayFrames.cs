using System.Buffers;
using System.Text.Encodings.Web;
using System.Text.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Relay;

public enum StepEdit
{
    Keep,
    Remove,
    Insert,
}

/// <summary>Writes relay frames with Utf8JsonWriter; a forwarded member is copied as its received bytes.</summary>
internal static class RelayFrames
{
    private static readonly JsonWriterOptions Options = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping, SkipValidation = true };

    private static readonly JsonReaderOptions ReaderOptions = new() { MaxDepth = 4096 };

    public static byte[] Pair(string first, string second) =>
        Write(writer =>
        {
            writer.WriteStartArray();
            writer.WriteStringValue(first);
            writer.WriteStringValue(second);
            writer.WriteEndArray();
        });

    public static byte[] CliFailure(string type, string sessionId, string requestId, string error) =>
        Write(writer =>
        {
            Head(writer, type, sessionId, requestId);
            writer.WriteBoolean("ok", false);
            writer.WriteString("error", error);
            writer.WriteEndObject();
        });

    /// <summary>Wraps a checked member of the answer in the CLI result envelope, sizing the buffer once.</summary>
    public static byte[] CliMember(string type, string sessionId, string requestId, bool ok, string member, ReadOnlySpan<byte> raw)
    {
        var head = new ArrayBufferWriter<byte>(256);
        using (var writer = new Utf8JsonWriter(head, Options))
        {
            Head(writer, type, sessionId, requestId);
            writer.WriteBoolean("ok", ok);
            writer.WritePropertyName(member);
        }
        var frame = new byte[head.WrittenCount + raw.Length + 1];
        head.WrittenSpan.CopyTo(frame);
        raw.CopyTo(frame.AsSpan(head.WrittenCount));
        frame[^1] = (byte)'}';
        return frame;
    }

    public static byte[] BrowserCancel(string type, string sessionId, string requestId) =>
        Write(writer =>
        {
            Envelope(writer, type, sessionId, requestId);
            writer.WriteEndObject();
        });

    public static byte[] PwExtRequest(string sessionId, string requestId, ReadOnlySpan<byte> request, StepEdit edit, string? step, double timeoutMs, IReadOnlyList<string>? phiSites = null)
    {
        var buffer = new ArrayBufferWriter<byte>(request.Length + 256);
        using (var writer = new Utf8JsonWriter(buffer, Options))
        {
            Envelope(writer, PwExtFormat.BrowserRequestType, sessionId, requestId);
            writer.WritePropertyName("request");
            WriteRequest(writer, request, edit, step, phiSites);
            writer.WriteNumber("timeoutMs", timeoutMs);
            writer.WriteEndObject();
        }
        return buffer.WrittenSpan.ToArray();
    }

    public static byte[] InboxRequest(string sessionId, string requestId, ReadOnlySpan<byte> request)
    {
        var buffer = new ArrayBufferWriter<byte>(request.Length + 256);
        using (var writer = new Utf8JsonWriter(buffer, Options))
        {
            Envelope(writer, InboxFormat.BrowserRequestType, sessionId, requestId);
            writer.WritePropertyName("request");
            writer.WriteRawValue(request, skipInputValidation: true);
            writer.WriteEndObject();
        }
        return buffer.WrittenSpan.ToArray();
    }

    public static byte[] ProtoRequest(string sessionId, string requestId, string phase, string slug, string markedUrl, double timeoutMs) =>
        Write(writer =>
        {
            Envelope(writer, ProtoFormat.BrowserRequestType, sessionId, requestId);
            writer.WriteString("phase", phase);
            writer.WriteString("slug", slug);
            writer.WriteString("markedUrl", markedUrl);
            writer.WriteNumber("timeoutMs", timeoutMs);
            writer.WriteEndObject();
        });

    /// <summary>Copies a frame without <c>data.previewDataUrl</c>, as the Bun proto salvage hook does.</summary>
    public static byte[] WithoutPreview(ReadOnlySpan<byte> frame)
    {
        var buffer = new ArrayBufferWriter<byte>(4096);
        var reader = new Utf8JsonReader(frame, ReaderOptions);
        using (var writer = new Utf8JsonWriter(buffer, Options))
        {
            reader.Read();
            writer.WriteStartObject();
            while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
            {
                var name = reader.GetString()!;
                reader.Read();
                writer.WritePropertyName(name);
                if (name == "data" && reader.TokenType == JsonTokenType.StartObject)
                {
                    writer.WriteStartObject();
                    while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
                    {
                        var key = reader.GetString()!;
                        reader.Read();
                        var raw = RawValue(ref reader, frame);
                        if (key == "previewDataUrl")
                            continue;
                        writer.WritePropertyName(key);
                        writer.WriteRawValue(raw, skipInputValidation: true);
                    }
                    writer.WriteEndObject();
                    continue;
                }
                writer.WriteRawValue(RawValue(ref reader, frame), skipInputValidation: true);
            }
            writer.WriteEndObject();
        }
        return buffer.WrittenSpan.ToArray();
    }

    private static void WriteRequest(Utf8JsonWriter writer, ReadOnlySpan<byte> request, StepEdit edit, string? step, IReadOnlyList<string>? phiSites)
    {
        if (edit == StepEdit.Keep && phiSites is null)
        {
            writer.WriteRawValue(request, skipInputValidation: true);
            return;
        }
        var reader = new Utf8JsonReader(request, ReaderOptions);
        reader.Read();
        writer.WriteStartObject();
        while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
        {
            var name = reader.GetString()!;
            reader.Read();
            var raw = RawValue(ref reader, request);
            if (edit == StepEdit.Remove && name == "step")
                continue;
            if (phiSites is not null && name == "phiSites")
                continue;
            writer.WritePropertyName(name);
            writer.WriteRawValue(raw, skipInputValidation: true);
        }
        if (edit == StepEdit.Insert && step is not null)
            writer.WriteString("step", step);
        if (phiSites is not null)
        {
            writer.WriteStartArray("phiSites");
            foreach (var site in phiSites)
                writer.WriteStringValue(site);
            writer.WriteEndArray();
        }
        writer.WriteEndObject();
    }

    private static ReadOnlySpan<byte> RawValue(ref Utf8JsonReader reader, ReadOnlySpan<byte> json)
    {
        var start = (int)reader.TokenStartIndex;
        reader.Skip();
        return json[start..(int)reader.BytesConsumed];
    }

    private static void Head(Utf8JsonWriter writer, string type, string sessionId, string requestId)
    {
        writer.WriteStartObject();
        writer.WriteString("type", type);
        writer.WriteString("sessionId", sessionId);
        writer.WriteString("requestId", requestId);
    }

    private static void Envelope(Utf8JsonWriter writer, string type, string sessionId, string requestId)
    {
        writer.WriteStartObject();
        writer.WriteString("type", type);
        writer.WriteString("sessionId", sessionId);
        writer.WriteNumber("protocolVersion", ChatFormat.ProtocolVersion);
        writer.WriteString("requestId", requestId);
    }

    private static byte[] Write(Action<Utf8JsonWriter> body)
    {
        var buffer = new ArrayBufferWriter<byte>(256);
        using (var writer = new Utf8JsonWriter(buffer, Options))
            body(writer);
        return buffer.WrittenSpan.ToArray();
    }
}
