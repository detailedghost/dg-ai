using Dg.Core.Paths;

namespace Dg.Daemon.Gate;

/// <summary>Decides whether a daemon verb runs natively in this home, as shouldSkip and assertNotBlocked of the Bun preAction do.</summary>
public static class VerbGate
{
    public static bool StampSkipped(string path) => path is "serve" or "status" or "completion" or "autostart status";

    public static bool LegacyExempt(string path) => path is "serve" or "completion";

    public static bool IsNative(string path, IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(path);
        ArgumentNullException.ThrowIfNull(env);
        var stampSkipped = StampSkipped(path);
        var legacyExempt = LegacyExempt(path);
        if (stampSkipped && legacyExempt)
            return true;
        var resolved = DgPaths.Resolve(DgPathSeams.Current(env));
        if (!resolved.IsOk || resolved.Value is not { } paths)
            return false;
        if (!legacyExempt && LegacyLayoutProbe.Exists(paths))
            return false;
        return stampSkipped || PrestartStamp.Read(PrestartStamp.PathFor(paths)) == PrestartStamp.Current;
    }
}
