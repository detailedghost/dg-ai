namespace Dg.Core.Daemon;

public enum DaemonOwnership
{
    Ours,
    Foreign,
    Unknown,
}

/// <summary>Port of legacy-daemon-identity.ts.</summary>
public static class LegacyDaemonIdentity
{
    private const double PidFileStartSlackMs = 2000;
    private const string DaemonWord = "dg-daemon";

    public static bool IsDaemonServeArgs(IReadOnlyList<string> args)
    {
        ArgumentNullException.ThrowIfNull(args);
        var serve = false;
        var daemon = false;
        for (var i = 0; i < args.Count; i++)
        {
            serve |= args[i] is "serve" or "__serve";
            daemon |= IsDaemonArg(args[i]);
            if (IsDgProgram(args[i]) && i + 2 < args.Count && args[i + 1] == "daemon" && args[i + 2] == "serve")
                return true;
        }
        return serve && daemon;
    }

    public static DaemonOwnership Classify(ProcessIdentity identity, double? pidFileMtimeMs) =>
        identity switch
        {
            ProcessIdentity.Dead => DaemonOwnership.Foreign,
            ProcessIdentity.Found found when !IsDaemonServeArgs(found.Args) => DaemonOwnership.Foreign,
            ProcessIdentity.Found when pidFileMtimeMs is null => DaemonOwnership.Unknown,
            ProcessIdentity.Found found => found.StartMs <= pidFileMtimeMs + PidFileStartSlackMs ? DaemonOwnership.Ours : DaemonOwnership.Foreign,
            _ => DaemonOwnership.Unknown,
        };

    public static DaemonOwnership Identify(int pid, string pidFile) => Classify(ProcessIdentityReader.Read(pid), MtimeMs(pidFile));

    private static double? MtimeMs(string pidFile)
    {
        try
        {
            return File.Exists(pidFile) ? (File.GetLastWriteTimeUtc(pidFile) - DateTime.UnixEpoch).TotalMilliseconds : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static bool IsSeparator(char c) => c is '/' or '\\';

    private static bool IsDaemonArg(string arg)
    {
        for (var at = arg.IndexOf(DaemonWord, StringComparison.Ordinal); at >= 0; at = arg.IndexOf(DaemonWord, at + 1, StringComparison.Ordinal))
        {
            var end = at + DaemonWord.Length;
            if ((at == 0 || IsSeparator(arg[at - 1])) && (end == arg.Length || IsSeparator(arg[end]) || arg[end] == '.'))
                return true;
        }
        return false;
    }

    private static bool IsDgProgram(string arg)
    {
        var name = arg.EndsWith(".exe", StringComparison.Ordinal) ? arg[..^4] : arg;
        return name == "dg" || (name.EndsWith("dg", StringComparison.Ordinal) && name.Length > 2 && IsSeparator(name[^3]));
    }
}
