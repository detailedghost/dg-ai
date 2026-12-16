namespace Dg.Daemon.Services;

/// <summary>rotateLogIfLarge: a log above the limit is copied to .1 and truncated in place.</summary>
public static class LogRotation
{
    public static void RotateIfLarge(string path, long maxBytes)
    {
        ArgumentNullException.ThrowIfNull(path);
        var info = new FileInfo(path);
        if (!info.Exists || info.Length <= maxBytes)
            return;
        File.Copy(path, path + ".1", overwrite: true);
        using var stream = new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete);
        stream.SetLength(0);
    }
}
