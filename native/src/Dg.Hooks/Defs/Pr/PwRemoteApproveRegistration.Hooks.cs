using Dg.Hooks.Engine;

namespace Dg.Hooks.Defs.Pr;

internal static class PwRemoteApproveRegistration
{
    public static IHook[] Create() => Create(new PrHookHost());

    public static IHook[] Create(PrHookHost host) =>
        [
            new PwRemoteApproveHook(host, "claude", RemoteApproveOutput.None),
            new PwRemoteApproveHook(host, "codex", RemoteApproveOutput.None),
            new PwRemoteApproveHook(host, "qwen", RemoteApproveOutput.Permission),
        ];
}
