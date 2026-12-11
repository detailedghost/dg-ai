using System.Buffers;
using System.Text.Json;
using System.Text.Json.Serialization;
using Dg.Core.Json;

namespace Dg.Daemon.Http;

internal sealed class JsStringJsonConverter : JsonConverter<string>
{
    public override string? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) => reader.GetString();

    public override void Write(Utf8JsonWriter writer, string value, JsonSerializerOptions options)
    {
        var buffer = new ArrayBufferWriter<byte>();
        new JsJsonWriter(buffer).String(value);
        writer.WriteRawValue(buffer.WrittenSpan, skipInputValidation: true);
    }
}
