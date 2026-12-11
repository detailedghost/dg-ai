using Dg.Daemon.Http;
using Dg.Daemon.Serve;

namespace Dg.Daemon.State;

public sealed record DaemonIdentity(string InstanceId, string DaemonId, int Port, string WslNetworkingMode)
{
    public string KeySource { get; init; } = HttpBodies.KeySourceInterim;

    public int UserVersion { get; init; }
}

public sealed record DaemonState
{
    public required DaemonIdentity Identity { get; init; }
    public required ShutdownState Shutdown { get; init; }
    public required HttpState Http { get; init; }

    public static DaemonState Start(DaemonIdentity identity) =>
        new()
        {
            Identity = identity,
            Shutdown = ShutdownState.Running,
            Http = HttpState.Empty,
        };
}
