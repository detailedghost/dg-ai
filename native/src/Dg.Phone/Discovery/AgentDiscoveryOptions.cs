namespace Dg.Phone.Discovery;

public sealed record AgentDiscoveryOptions
{
    public required IReadOnlyDictionary<string, string?> Env { get; init; }

    public required string Home { get; init; }

    public required string SessionsDir { get; init; }

    public required string DaemonDb { get; init; }

    public required string Cwd { get; init; }

    public required TimeProvider Time { get; init; }

    public string? SessionId { get; init; }

    public Action<string>? Log { get; init; }
}
