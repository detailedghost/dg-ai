using Dg.Completion;
using Dg.Config;
using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Core.Paths;
using Dg.Daemon;
using Dg.Daemon.Track;
using Dg.Hooks;
using Dg.Hooks.Engine;
using Dg.Phone.Listener;
using Dg.Plugins;
using Dg.Routing;

namespace Dg.Cli;

internal static class CompositionRoot
{
    public static Route BuildRoute() => new(Commands());

    public static ICommand[] Commands()
    {
        var hooks = new Lazy<IHook[]>(HookCatalog.Create);
        var engine = new Lazy<HookEngine>(() => HookCatalog.CreateEngine(hooks.Value));
        var version = VersionCommand.Current();
        return
        [
            new CompleteGateCommand(new CompleteCommand()),
            new HooksRunCommand(() => engine.Value, () => hooks.Value),
            new VersionCommand(version, OutputWriter.Out),
            .. ConfigCommands.Create(ProcessEnvironment.Capture(), OutputWriter.Out, OutputWriter.Err),
            .. PluginCommands.Create(ProcessEnvironment.Capture(), OutputWriter.Out, OutputWriter.Err),
            .. DaemonCommands.Create(ProcessEnvironment.Capture(), OutputWriter.Out, OutputWriter.Err, new CoreLauncher(CoreLauncher.DefaultPath()), version),
            new TrackCommand(ProcessEnvironment.Capture(), OutputWriter.Out, OutputWriter.Err),
            new PhoneListenCommand(version),
        ];
    }
}
