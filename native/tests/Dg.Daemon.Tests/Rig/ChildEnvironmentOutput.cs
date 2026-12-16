namespace Dg.Daemon.Tests.Rig;

internal static class ChildEnvironmentOutput
{
    public static string WithoutPlatformAdditions(string output) =>
        string.Concat(output.Split('\n', StringSplitOptions.RemoveEmptyEntries).Where(line => !line.StartsWith("__CF_USER_TEXT_ENCODING=", StringComparison.Ordinal)).Select(line => line + "\n"));
}
