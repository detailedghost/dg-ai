namespace Dg.Daemon.Gate;

public static class PrestartCheck
{
    public const double MinimumJobsVersion = 2;

    public static PrestartDecision Evaluate(PrestartFacts facts)
    {
        ArgumentNullException.ThrowIfNull(facts);
        var reasons = PrestartReason.None;
        if (facts.Stamp != facts.Expected)
            reasons |= PrestartReason.StampNotCurrent;
        if (facts.DbUserVersion < facts.Expected.Schema)
            reasons |= PrestartReason.DbBelowCurrent;
        if (!(facts.JobsVersion >= MinimumJobsVersion))
            reasons |= PrestartReason.JobsConfigOld;
        if (facts.ActiveDaemon is { Live: true, SameStateDir: false })
            reasons |= PrestartReason.LiveRival;
        if (facts.LegacyLayout)
            reasons |= PrestartReason.LegacyLayout;
        if (facts.MigrateGate && !facts.CredLive)
            reasons |= PrestartReason.DgDbNotLive;
        if (facts.CredentialsUnfenced)
            reasons |= PrestartReason.CredentialsNotFenced;
        return new PrestartDecision(reasons);
    }
}
