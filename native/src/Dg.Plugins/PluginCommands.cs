using Dg.Core.Abstractions;
using Dg.Core.Output;

namespace Dg.Plugins;

public static class PluginCommands
{
    public static ICommand[] Create(
        IReadOnlyDictionary<string, string?> env,
        OutputWriter output,
        OutputWriter error
    ) =>
        [
            new PluginListCommand(env, output, error),
            new PluginVerifyCommand(env, output, error),
            new PluginEnableCommand(env, output, error),
            new PluginDisableCommand(env, output, error),
        ];
}
