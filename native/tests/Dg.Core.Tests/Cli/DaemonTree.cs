using Dg.Core.Cli;

namespace Dg.Core.Tests.Cli;

internal static class DaemonTree
{
    public static CommandNode Load()
    {
        using var stream = File.OpenRead(FindTreePath());
        return CommandTreeReader.Read(stream, "daemon-command-tree.json");
    }

    private static string FindTreePath()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var candidate = Path.Combine(dir.FullName, "pkg", "common", "data", "daemon-command-tree.json");
            if (File.Exists(candidate))
                return candidate;
        }
        throw new FileNotFoundException("daemon-command-tree.json not found above the test assembly");
    }
}
