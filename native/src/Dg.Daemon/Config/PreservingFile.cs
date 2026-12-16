using Dg.Core.Paths;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Config;

/// <summary>The writeFilePreserving of fs.ts: an atomic replace through a link that keeps the mode of an existing file.</summary>
internal static class PreservingFile
{
    public const UnixFileMode OwnerReadWrite = UnixFileMode.UserRead | UnixFileMode.UserWrite;

    public static void Write(string path, ReadOnlySpan<byte> data, UnixFileMode newMode = OwnerReadWrite)
    {
        var target = Target(path);
        var windows = OperatingSystem.IsWindows();
        var mode = !windows && File.Exists(target) ? File.GetUnixFileMode(target) : newMode;
        var temp = $"{target}.{Environment.ProcessId}.{Guid.NewGuid()}.tmp";
        try
        {
            var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write, Share = FileShare.None };
            if (!windows)
                options.UnixCreateMode = mode;
            using (var stream = new FileStream(temp, options))
                stream.Write(data);
            if (!windows)
                File.SetUnixFileMode(temp, mode);
            File.Move(temp, target, overwrite: true);
        }
        catch
        {
            File.Delete(temp);
            throw;
        }
    }

    private static string Target(string path)
    {
        if (File.Exists(path))
            return RealPath.Resolve(path) ?? path;
        var info = new FileInfo(path);
        if (info.LinkTarget is not null)
            throw new DaemonCliException($"{path} is a symlink to a missing file; fix the link and run the command again");
        return path;
    }
}
