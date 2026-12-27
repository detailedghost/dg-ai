using System.Text;

namespace Dg.Core.Config;

public static class ConfigFileWriter
{
    private const UnixFileMode OwnerOnly = UnixFileMode.UserRead | UnixFileMode.UserWrite;

    public static void Write(string path, string text)
    {
        if (DroppedPhiSite(path, text) is { } dropped)
            throw new ConfigRefusedException(
                $"dg config: this change removes or narrows the PHI site {dropped}, and dg does not do that for an agent. Next: the person edits config.toml."
            );
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var target = File.Exists(path) ? new FileInfo(path).ResolveLinkTarget(true)?.FullName ?? path : path;
        var mode = OperatingSystem.IsWindows() ? OwnerOnly : File.Exists(target) ? File.GetUnixFileMode(target) : OwnerOnly;
        var temp = $"{target}.{Environment.ProcessId}.tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                if (!OperatingSystem.IsWindows())
                    File.SetUnixFileMode(temp, mode);
                stream.Write(new UTF8Encoding(false).GetBytes(text));
                stream.Flush(true);
            }
            File.Move(temp, target, overwrite: true);
        }
        finally
        {
            File.Delete(temp);
        }
    }

    private static string? DroppedPhiSite(string path, string text)
    {
        if (!File.Exists(path))
            return null;
        var before = DgConfig.Parse(File.ReadAllText(path), path);
        var after = DgConfig.Parse(text, path);
        if ((before.Error ?? after.Error) is { } unknown)
            throw new ConfigRefusedException(ConfigErrorText.Render(unknown));
        return before.Value!.PwPhiSites.FirstOrDefault(site => !after.Value!.PwPhiSites.Any(kept => SiteKey.Covers(kept, site)));
    }
}

public sealed class ConfigRefusedException(string message) : Exception(message);
