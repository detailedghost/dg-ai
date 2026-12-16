using Dg.Core.Config;

namespace Dg.Daemon.Gate;

/// <summary>Decides whether the daemon words run natively: DG_FRONT=0, then DG_DAEMON_NATIVE, then daemon.native.</summary>
public static class DaemonGate
{
    public const string Variable = "DG_DAEMON_NATIVE";

    public static bool IsNative(IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(env);
        return env.GetValueOrDefault("DG_FRONT") != "0" && NativeGate.IsEnabled(env, Variable, static toml => toml.DaemonNative);
    }

    public static bool IsForced(IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(env);
        return env.GetValueOrDefault(Variable) == "1";
    }
}
