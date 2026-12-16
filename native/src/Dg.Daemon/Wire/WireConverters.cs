using System.Buffers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using Dg.Core.Credentials;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

internal sealed class SecretJsonConverter : JsonConverter<Secret>
{
    public override Secret? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        using var document = JsonDocument.ParseValue(ref reader);
        var parsed = JsJson.Parse(Encoding.UTF8.GetBytes(document.RootElement.GetRawText()));
        return parsed.Kind == JsKind.String ? new Secret(parsed.AsString()) : throw new JsonException("the secret is not a string");
    }

    public override void Write(Utf8JsonWriter writer, Secret value, JsonSerializerOptions options)
    {
        var buffer = new ArrayBufferWriter<byte>();
        new JsJsonWriter(buffer).String(value.Reveal());
        writer.WriteRawValue(buffer.WrittenSpan, skipInputValidation: true);
    }
}

internal sealed class JsValueJsonConverter : JsonConverter<JsValue>
{
    public override bool HandleNull => true;

    public override JsValue? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
    {
        using var document = JsonDocument.ParseValue(ref reader);
        return JsJson.Parse(Encoding.UTF8.GetBytes(document.RootElement.GetRawText()));
    }

    public override void Write(Utf8JsonWriter writer, JsValue value, JsonSerializerOptions options)
    {
        if (value is null)
            writer.WriteNullValue();
        else
            writer.WriteRawValue(JsJson.Stringify(value), skipInputValidation: true);
    }
}
