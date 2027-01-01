using Dg.Daemon.Assets;
using Dg.Daemon.Gate;
using Dg.Daemon.Http;
using Dg.Daemon.Log;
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

    public Jobs.JobInterpreter? Jobs { get; init; }

    public Dg.Core.Config.ConfigLocation? Settings { get; init; }

    public string AssetsDir { get; init; } = "";

    /// <summary>False when the pid file named another port before this start, so the start sweep is skipped.</summary>
    public bool OwnsAssetRoot { get; init; } = true;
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
            .. context.Jobs is { } jobs ? [jobs] : Array.Empty<IEffectInterpreter>(),
            .. context.Settings is { } settings ? [new Settings.SettingsInterpreter(settings)] : Array.Empty<IEffectInterpreter>(),
            new ChildInterpreter(),
            new AssetInterpreter(context.Store, context.Logger, context.ConfigPath ?? "", context.AssetsDir, context.OwnsAssetRoot),
        ];
}
