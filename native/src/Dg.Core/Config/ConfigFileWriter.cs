using System.Text;
using Dg.Core.Files;

namespace Dg.Core.Config;

public static class ConfigFileWriter
{
    private const UnixFileMode OwnerOnly = UnixFileMode.UserRead | UnixFileMode.UserWrite;

    /// <summary>The lock file that the Bun writer of config.toml holds too.</summary>
    private const string LockFile = ".config.lock";

    /// <summary>Replaces the file when it still holds the text that the change came from; false when another writer changed it.</summary>
    public static bool TryReplace(string path, string before, string text)
    {
        try
        {
            return InstallLock.With(
                Path.GetDirectoryName(TargetOf(path))!,
                () =>
                {
                    if ((File.Exists(path) ? File.ReadAllText(path) : "") != before)
                        return false;
                    WriteLocked(path, text);
                    return true;
                },
                new InstallLockOptions { FileName = LockFile, Tries = 100 }
            );
        }
        catch (InstallLockHeldException held)
        {
            throw new ConfigRefusedException($"dg config: {held.Message}");
        }
    }

    private static void WriteLocked(string path, string text)
    {
        if (DroppedPhiSite(path, text) is { } dropped)
            throw new ConfigRefusedException(
                $"dg config: this change removes or narrows the PHI site {dropped}, and dg does not do that for an agent. Next: the person edits config.toml."
            );
        var target = TargetOf(path);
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

    private static string TargetOf(string path) => File.Exists(path) ? new FileInfo(path).ResolveLinkTarget(true)?.FullName ?? path : path;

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
