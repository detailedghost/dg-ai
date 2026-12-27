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

    /// <summary>Null when the reply has a broken entry in one of its lists.</summary>
    public static LocalReply? ReadReply(ReadOnlySpan<byte> payload) =>
        JsonSerializer.Deserialize(payload, LocalJsonContext.Default.LocalReply) is { } reply
        && (reply.Results?.TrueForAll(IsWhole) ?? true)
        && (reply.Links?.TrueForAll(IsWhole) ?? true)
            ? reply
            : null;

    private static bool IsWhole(RelayOutcome? outcome) =>
        outcome is { Relay: not null, Status: RelayOutcome.Ok or RelayOutcome.Unconfirmed or RelayOutcome.Rejected };

    private static bool IsWhole(LinkState? link) => link is { Peer: not null, State: not null };
}
