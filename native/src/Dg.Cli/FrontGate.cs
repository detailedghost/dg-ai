using Dg.Core.Config;

namespace Dg.Cli;

internal static class FrontGate
{
    public static bool IsNative(IReadOnlyDictionary<string, string?> env) =>
        NativeGate.IsEnabled(env, "DG_FRONT", static toml => toml.FrontEnabled);
}
