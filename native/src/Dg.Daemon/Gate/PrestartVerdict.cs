using System.Globalization;

namespace Dg.Daemon.Gate;

public static class PrestartVerdict
{
    public static (string? Failure, IReadOnlyList<string> Warnings) Evaluate(PrestartFacts after)
    {
        ArgumentNullException.ThrowIfNull(after);
        if (after.Stamp != after.Expected)
            return (StampFailure(after), []);
        var warnings = new List<string>(2);
        if (!(after.JobsVersion >= PrestartCheck.MinimumJobsVersion))
            warnings.Add("dg daemon: config.json still has no jobsVersion of 2 or more after the one-shot; serving anyway");
        if (after.ActiveDaemon is { Live: true, SameStateDir: false } rival)
        {
            var record = rival.Record;
            warnings.Add(
                string.Create(
                    CultureInfo.InvariantCulture,
                    $"dg daemon: the daemon of {record.Home ?? record.StateDir} (pid {record.Pid}, port {record.Port}) is still running, so two daemons run"
                )
            );
        }
        return (null, warnings);
    }

    private static string StampFailure(PrestartFacts after)
    {
        var found = after.Stamp is { } stamp
            ? string.Create(CultureInfo.InvariantCulture, $"version {stamp.Version} schema {stamp.Schema}")
            : "version none";
        return string.Create(
            CultureInfo.InvariantCulture,
            $"the one-shot left a prestart stamp that does not name this binary: stamp {found}, binary version {after.Expected.Version} schema {after.Expected.Schema}"
        );
    }
}
