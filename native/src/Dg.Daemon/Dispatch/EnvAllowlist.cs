using Dg.Core.Paths;

namespace Dg.Daemon.Dispatch;

/// <summary>buildAllowedEnv of dispatch/env-allowlist.ts over a given daemon environment.</summary>
public static class EnvAllowlist
{
    private static readonly string[] PosixKeys = ["PATH", "HOME", "LANG", "TZ"];
    private static readonly string[] Win32Keys = ["PATH", "HOME", "LANG", "TZ", "SystemRoot", "USERPROFILE", "TEMP", "PATHEXT"];

    public static Dictionary<string, string> BuildAllowedEnv(IReadOnlyDictionary<string, string?> daemon, bool windows)
    {
        ArgumentNullException.ThrowIfNull(daemon);
        var env = new Dictionary<string, string>(ProcessEnvironment.ComparerFor(windows));
        foreach (var key in windows ? Win32Keys : PosixKeys)
        {
            if (ProcessEnvironment.Get(daemon, key, windows) is { } value)
                env[key] = value;
        }
        return env;
    }
}
