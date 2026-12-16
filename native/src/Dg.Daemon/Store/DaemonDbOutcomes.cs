namespace Dg.Daemon.Store;

public sealed record DaemonDbOptions
{
    public int BusyTimeoutMs { get; init; } = DaemonDb.BusyTimeoutMs;

    public Action<string>? Warn { get; init; }
}

public abstract record ADaemonDbOpenOutcome;

public sealed record DaemonDbOpened(DaemonDb Db) : ADaemonDbOpenOutcome;

public sealed record DaemonDbNeedsBunMigration(int UserVersion) : ADaemonDbOpenOutcome;
