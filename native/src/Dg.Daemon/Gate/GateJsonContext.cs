using System.Text.Json.Serialization;

namespace Dg.Daemon.Gate;

internal sealed class StampFile
{
    public string? Version { get; init; }

    public int? Schema { get; init; }
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(StampFile))]
internal sealed partial class GateJsonContext : JsonSerializerContext;
