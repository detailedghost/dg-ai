using Dg.Hooks.Engine;

namespace Dg.Hooks.Defs.Pr;

internal static class PrHooksRegistration
{
    public static IHook[] Create()
    {
        var host = new PrHookHost();
        return [new PrConfirmHook(host), new PrProseHook(host), new StripAiCoauthorsHook(host)];
    }
}
