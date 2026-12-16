using Dg.Core.Paths;

namespace Dg.Core.Daemon;

/// <summary>Port of checkExecutableResolves of manifest-load.ts: argv[0] resolves on PATH, with no interpreter denylist.</summary>
public static class JobExecutables
{
    public static string? CheckResolves(string? executable, IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(env);
        if (string.IsNullOrEmpty(executable))
            return "has no executable in argv[0]";
        return ExecutableLookup.Which(executable, env) is null ? $"executable \"{executable}\" does not resolve on PATH" : null;
    }
}
