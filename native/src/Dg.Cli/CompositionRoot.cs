using Dg.Completion;
using Dg.Config;
using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Daemon;
using Dg.Hooks;
using Dg.Hooks.Engine;
using Dg.Phone.Cli;
using Dg.Plugins;
using Dg.Routing;

namespace Dg.Cli;

internal static class CompositionRoot
{
    public static Route BuildRoute(IReadOnlyDictionary<string, string?> env) => new(Commands(env));

    /// <summary>Every command shares the one copy of the environment.</summary>
    public static ICommand[] Commands(IReadOnlyDictionary<string, string?> env)
    {
        var hooks = new Lazy<IHook[]>(HookCatalog.Create);
        var engine = new Lazy<HookEngine>(() => HookCatalog.CreateEngine(hooks.Value));
        var version = VersionCommand.Current();
        return
        [
            new CompleteGateCommand(new CompleteCommand()),
            new HooksRunCommand(() => engine.Value, () => hooks.Value),
            new VersionCommand(version, OutputWriter.Out),
            .. ConfigCommands.Create(env, OutputWriter.Out, OutputWriter.Err),
            .. PluginCommands.Create(env, OutputWriter.Out, OutputWriter.Err),
            .. DaemonCommands.Create(env, OutputWriter.Out, OutputWriter.Err, new CoreLauncher(CoreLauncher.DefaultPath()), version),
            .. PhoneCommands.Create(env, OutputWriter.Out, OutputWriter.Err, version),
        ];
    }
}
