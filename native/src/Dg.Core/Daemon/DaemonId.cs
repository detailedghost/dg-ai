using System.Text;
using Dg.Core.Files;
using Dg.Core.Json;
using Dg.Core.Paths;

namespace Dg.Core.Daemon;

public static class DaemonId
{
    public static string PathFor(DgPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        return Path.Combine(paths.DaemonDir, "daemon.id");
    }

    public static string Ensure(DgPaths paths)
    {
        var path = PathFor(paths);
        if (ReadId(path) is { } existing)
            return existing;
        PrivateFile.EnsureDirectory(paths.DaemonDir);
        var candidate = $"{path}.{Environment.ProcessId}.{Guid.NewGuid()}.tmp";
        try
        {
            PrivateFile.Create(candidate, Encoding.UTF8.GetBytes(OwnerToken.Mint()));
            HardLink.TryCreate(candidate, path);
        }
        finally
        {
            File.Delete(candidate);
        }
        return ReadId(path) ?? throw new InvalidOperationException("The daemon identity could not be created.");
    }

    private static string? ReadId(string path)
    {
        if (!File.Exists(path))
            return null;
        var id = JsWhiteSpace.Trim(Encoding.UTF8.GetString(PrivateFile.ReadAllBytes(path)));
        return id.Length > 0 ? id : null;
    }
}
