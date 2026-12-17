namespace Dg.Daemon.Gate;

public sealed record PrestartFacts
{
    public required PrestartStamp Expected { get; init; }

    public PrestartStamp? Stamp { get; init; }

    public int? DbUserVersion { get; init; }

    public double? JobsVersion { get; init; }

    public ActiveDaemonFact? ActiveDaemon { get; init; }

    public bool LegacyLayout { get; init; }

    public bool MigrateGate { get; init; }

    public bool CredLive { get; init; }

    public bool CredentialsUnfenced { get; init; }
}

[Flags]
public enum PrestartReason
{
    None = 0,
    StampNotCurrent = 1,
    DbBelowCurrent = 2,
    JobsConfigOld = 4,
    LiveRival = 8,
    LegacyLayout = 16,
    DgDbNotLive = 32,
    CredentialsNotFenced = 64,
}

public sealed record PrestartDecision(PrestartReason Reasons)
{
    public bool RunOneShot => Reasons != PrestartReason.None;
}
