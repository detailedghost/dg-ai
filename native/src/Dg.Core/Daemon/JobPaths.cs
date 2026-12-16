using Dg.Core.Paths;

namespace Dg.Core.Daemon;

public static class JobPaths
{
    public static bool InsideRoot(string root, string dir) => InsideRoot(root, dir, Host);

    public static bool InsideRoot(string root, string dir, DgPlatform platform) => InsideRoot(root, dir, PathFlavor.For(platform));

    internal static bool InsideRoot(string root, string dir, PathFlavor flavor)
    {
        ArgumentNullException.ThrowIfNull(root);
        ArgumentNullException.ThrowIfNull(dir);
        var cwd = Environment.CurrentDirectory;
        var from = Fold(flavor.Resolve(root, cwd), flavor);
        var to = Fold(flavor.Resolve(dir, cwd), flavor);
        if (from.Length >= to.Length || !to.StartsWith(from, StringComparison.Ordinal))
            return false;
        return from[^1] == flavor.Separator || to[from.Length] == flavor.Separator;
    }

    public static bool IsAbsolute(string path) => Host.IsAbsolute(path);

    public static bool IsAbsolute(string path, DgPlatform platform) => PathFlavor.For(platform).IsAbsolute(path);

    public static string Resolve(string baseDir, string path) => Host.Resolve(path, Host.Resolve(baseDir, Environment.CurrentDirectory));

    private static PathFlavor Host => PathFlavor.For(OperatingSystem.IsWindows() ? DgPlatform.Windows : DgPlatform.Linux);

    private static string Fold(string path, PathFlavor flavor) => flavor.Windows ? path.ToLowerInvariant() : path;
}
