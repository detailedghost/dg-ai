using Dg.Daemon.Assets;
using Dg.Daemon.Credentials;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Http;
using Dg.Daemon.Relay;
using Dg.Daemon.Runtime;
using Dg.Daemon.Jobs;
using Dg.Daemon.Overwatch;
using Dg.Daemon.Serve;
using Dg.Daemon.Services;
using Dg.Daemon.Sessions;
using Dg.Daemon.Sockets;

namespace Dg.Daemon.State;

public sealed record DaemonIdentity(string InstanceId, string DaemonId, int Port, string WslNetworkingMode)
{
    public string KeySource { get; init; } = HttpBodies.KeySourceInterim;

    public int UserVersion { get; init; }

    public int Pid { get; init; } = OwnProcess.Id;

    public string? Home { get; init; }

    public string StateDir { get; init; } = "";
}

public sealed record DaemonState
{
    public required DaemonIdentity Identity { get; init; }
    public required ShutdownState Shutdown { get; init; }
    public required HttpState Http { get; init; }
    public SessionsState Sessions { get; init; } = SessionsState.Empty;
    public SocketsState Sockets { get; init; } = SocketsState.Empty;
    public RelayState Relay { get; init; } = RelayState.Empty;
    public AssetState Assets { get; init; } = AssetState.Empty;
    public CredentialsState Credentials { get; init; } = CredentialsState.Empty;
    public DispatchState Dispatch { get; init; } = DispatchState.Empty;
    public JobsState Jobs { get; init; } = JobsState.Empty;
    public ServicesState Services { get; init; } = ServicesState.Empty;
    public OverwatchState Overwatch { get; init; } = OverwatchState.Empty;

    public static DaemonState Start(DaemonIdentity identity) =>
        new()
        {
            Identity = identity,
            Shutdown = ShutdownState.Running,
            Http = HttpState.Empty,
        };
}
