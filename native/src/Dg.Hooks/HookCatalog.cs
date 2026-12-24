using Dg.Hooks.Defs.Pr;
using Dg.Hooks.Defs.Repo;
using Dg.Hooks.Defs.Text;
using Dg.Hooks.Engine;
using Dg.Hooks.Shared;

namespace Dg.Hooks;

public static class HookCatalog
{
    public static IHook[] Create() =>
        [
            .. PrHooksRegistration.Create(),
            .. PwRemoteApproveRegistration.Create(),
            .. TextHooksRegistration.Create(),
            .. RepoHooksRegistration.Create(),
        ];

    public static HookEngine CreateEngine(IEnumerable<IHook> hooks) =>
        new(hooks, Console.Error, Console.Out, HookDirectories.Process(), () => !Console.IsInputRedirected);
}
