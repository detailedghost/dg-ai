using Dg.Core.Cli;

namespace Dg.Daemon.Commands.Cli;

public static class DaemonCommandTree
{
    public const string ResourceName = "daemon-command-tree.json";

    public static CommandNode Load()
    {
        using var stream =
            typeof(DaemonCommandTree).Assembly.GetManifestResourceStream(ResourceName)
            ?? throw new InvalidOperationException($"embedded resource {ResourceName} is missing");
        return CommandTreeReader.Read(stream, ResourceName);
    }
}
