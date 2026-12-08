namespace Dg.Core.Paths;

public static class RealPath
{
    private const int MaxLinks = 40;

    public static string? Resolve(string path)
    {
        ArgumentNullException.ThrowIfNull(path);
        try
        {
            return path.Length == 0 ? null : ResolveCore(path);
        }
        catch (Exception e)
            when (e
                    is ArgumentException
                        or NotSupportedException
                        or IOException
                        or UnauthorizedAccessException
            )
        {
            return null;
        }
    }

    private static string? ResolveCore(string path)
    {
        var full = Path.GetFullPath(path);
        var root = Path.GetPathRoot(full)!;
        var pending = new LinkedList<string>(Split(full, root));
        var current = root;
        var links = 0;
        while (pending.First is { } node)
        {
            pending.RemoveFirst();
            var next = Path.Join(current, node.Value);
            FileSystemInfo info = Directory.Exists(next)
                ? new DirectoryInfo(next)
                : new FileInfo(next);
            if (info.LinkTarget is { } target)
            {
                if (++links > MaxLinks)
                    return null;
                var absolute = Path.GetFullPath(target, current);
                var targetRoot = Path.GetPathRoot(absolute)!;
                var parts = Split(absolute, targetRoot);
                for (var i = parts.Length - 1; i >= 0; i--)
                    pending.AddFirst(parts[i]);
                current = targetRoot;
                continue;
            }
            if (!info.Exists)
                return null;
            current = next;
        }
        return current;
    }

    private static string[] Split(string path, string root) =>
        path[root.Length..].Split(
            [Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar],
            StringSplitOptions.RemoveEmptyEntries
        );
}
