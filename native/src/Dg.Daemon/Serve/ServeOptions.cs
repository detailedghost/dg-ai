using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Daemon.Host;
using Dg.Daemon.Store;

namespace Dg.Daemon.Serve;

public sealed record ServeOptions(IReadOnlyDictionary<string, string?> Env, OutputWriter Error)
{
    public IHttpHost? Host { get; init; }

    public IShutdownSignals? Signals { get; init; }

    public Func<bool>? IsWsl { get; init; }

    public ICoreRunner? CoreRunner { get; init; }

    public string? ActiveDaemonPath { get; init; }

    public TimeProvider? Time { get; init; }

    public StoreSeams? Store { get; init; }

    /// <summary>Waits between keychain retries. Null uses the daemon default. An empty list does not retry.</summary>
    public IReadOnlyList<TimeSpan>? KeychainRetryDelays { get; init; }
}
