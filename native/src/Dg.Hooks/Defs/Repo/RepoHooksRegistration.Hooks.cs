using Dg.Hooks.Engine;

namespace Dg.Hooks.Defs.Repo;

internal static class RepoHooksRegistration
{
    public static IHook[] Create()
    {
        var runner = new ProcessCommandRunner();
        return
        [
            new SpecPlanLintHook(runner, Console.Error),
            new DailyPruneHook(
                Environment.GetEnvironmentVariable,
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                runner,
                new ProcessDetachedSpawner(),
                TimeProvider.System,
                Console.Out,
                Console.Error
            ),
        ];
    }
}
