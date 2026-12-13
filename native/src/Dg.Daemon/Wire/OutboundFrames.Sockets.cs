using Dg.Core.Credentials;

namespace Dg.Daemon.Wire;

public sealed record SessionAdoptBootstrap
{
    public required int Port { get; init; }

    public required string SessionId { get; init; }

    public required Secret Token { get; init; }

    public required string AgentIdentity { get; init; }

    public required string FriendlyName { get; init; }

    public required string DaemonId { get; init; }

    public required string GroupKey { get; init; }

    public required string GroupLabel { get; init; }
}

public sealed record SessionAdoptFrame
{
    public string Type { get; init; } = "session-adopt";

    public required SessionAdoptBootstrap Bootstrap { get; init; }
}
