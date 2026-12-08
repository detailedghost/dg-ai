using Dg.Core.Config;

namespace Dg.Phone.Listener;

public static class PhoneGate
{
    public static bool IsNative(IReadOnlyDictionary<string, string?> env) =>
        NativeGate.IsEnabled(env, "DG_PHONE_NATIVE", static toml => toml.PhoneNative);
}
