using System.Text.Json.Serialization;

namespace Dg.Daemon.Gate;

internal sealed class StampFile
{
    public string? Version { get; init; }

    public int? Schema { get; init; }
}

internal sealed class BreakerJson
{
    public string? Version { get; init; }

    public long[]? Starts { get; init; }

    public bool? Open { get; init; }
}

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(StampFile))]
[JsonSerializable(typeof(BreakerJson))]
internal sealed partial class GateJsonContext : JsonSerializerContext;
