using Dg.Daemon.Gate;
using Dg.Daemon.Http;
using Dg.Daemon.Log;
using Dg.Daemon.Relay;
using Dg.Daemon.Serve;
using Dg.Daemon.Sessions;
using Dg.Daemon.Sockets;
using Dg.Daemon.Store;

namespace Dg.Daemon.Runtime;

public sealed record InterpreterContext(
    TimeProvider Time,
    DaemonLogger Logger,
    string PidPath,
    string SessionsDir,
    HttpBridge Http,
    SendFrameInterpreter Sends,
    ServeControl Control,
    StoreInterpreter Store
)
{
    public string? ActiveDaemonPath { get; init; }

    public string? ConfigPath { get; init; }

    public string? ExecutablePath { get; init; }

    public CredentialsInterpreter? Credentials { get; init; }
}

public static class InterpreterRegistry
{
    public static IReadOnlyList<IEffectInterpreter> Create(InterpreterContext context) =>
        [
            new TimerInterpreter(context.Time),
            context.Sends,
            new LogInterpreter(context.Logger),
            new HttpInterpreter(context.Http),
            new ServeInterpreter(context.PidPath, context.Control),
            new ActiveDaemonInterpreter(context.ActiveDaemonPath, context.Time),
            context.Store,
            new SessionsInterpreter(context.SessionsDir),
            new SocketsInterpreter(context.ConfigPath ?? ""),
            new ExecutableLookupInterpreter(context.ExecutablePath),
            .. context.Credentials is { } credentials ? [credentials] : Array.Empty<IEffectInterpreter>(),
            new ChildInterpreter(),
            new DeleteStagedAssetInterpreter(),
        ];
}
