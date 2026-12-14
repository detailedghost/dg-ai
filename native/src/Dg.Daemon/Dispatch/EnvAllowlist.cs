namespace Dg.Daemon.Dispatch;

/// <summary>buildAllowedEnv of dispatch/env-allowlist.ts over a given daemon environment.</summary>
public static class EnvAllowlist
{
    private static readonly string[] PosixKeys = ["PATH", "HOME", "LANG", "TZ"];
    private static readonly string[] Win32Keys = ["PATH", "HOME", "LANG", "TZ", "SystemRoot", "USERPROFILE", "TEMP", "PATHEXT"];

    public static Dictionary<string, string> BuildAllowedEnv(IReadOnlyDictionary<string, string?> daemon, bool windows)
    {
        ArgumentNullException.ThrowIfNull(daemon);
        var env = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var key in windows ? Win32Keys : PosixKeys)
        {
            if (daemon.TryGetValue(key, out var value) && value is not null)
                env[key] = value;
        }
        return env;
    }
}
