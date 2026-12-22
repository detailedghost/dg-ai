using System.Text.Json;
using System.Text.Json.Serialization;

namespace Dg.Phone.Local;

[JsonSourceGenerationOptions(
    PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    GenerationMode = JsonSourceGenerationMode.Metadata
)]
[JsonSerializable(typeof(LocalRequest))]
[JsonSerializable(typeof(LocalReply))]
internal sealed partial class LocalJsonContext : JsonSerializerContext;

internal static class LocalJson
{
    public static byte[] Write(LocalReply reply) =>
        JsonSerializer.SerializeToUtf8Bytes(reply, LocalJsonContext.Default.LocalReply);

    public static byte[] Write(LocalRequest request) =>
        JsonSerializer.SerializeToUtf8Bytes(request, LocalJsonContext.Default.LocalRequest);

    public static LocalRequest? ReadRequest(ReadOnlySpan<byte> payload) =>
        JsonSerializer.Deserialize(payload, LocalJsonContext.Default.LocalRequest);

    public static LocalReply? ReadReply(ReadOnlySpan<byte> payload) =>
        JsonSerializer.Deserialize(payload, LocalJsonContext.Default.LocalReply);
}
