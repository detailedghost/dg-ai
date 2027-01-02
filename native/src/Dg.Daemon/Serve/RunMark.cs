using System.Text;
using Dg.Core.Files;

namespace Dg.Daemon.Serve;

/// <summary>Port of markRunning and markStopping of crash-notice.ts.</summary>
public static class RunMark
{
    public const string FileName = "running.json";
    public const string CrashFileName = "crashed.json";

    private const string BootIdPath = "/proc/sys/kernel/random/boot_id";

    public const string NoticeCommand = "__crash-notice";
    public const string GaveUp = "gave-up";

    /// <summary>Records that this daemon runs. True when the last daemon left its own mark, so nobody asked it to stop.</summary>
    public static bool Write(string daemonDir, int pid)
    {
        ArgumentException.ThrowIfNullOrEmpty(daemonDir);
        var mark = Path.Combine(daemonDir, FileName);
        var left = File.Exists(mark);
        PrivateFile.EnsureDirectory(daemonDir);
        if (left)
            File.Move(mark, Path.Combine(daemonDir, CrashFileName), overwrite: true);
        PrivateFile.WriteAtomic(mark, Encoding.UTF8.GetBytes($"{Head(pid)}\"bootId\":\"{BootId()}\"}}"));
        return left;
    }

    /// <summary>Records that a person, a signal or the idle limit asked the daemon <paramref name="pid"/> to stop.</summary>
    public static void Forget(string daemonDir, int pid)
    {
        ArgumentException.ThrowIfNullOrEmpty(daemonDir);
        var mark = Path.Combine(daemonDir, FileName);
        try
        {
            if (File.Exists(mark) && File.ReadAllText(mark).StartsWith(Head(pid), StringComparison.Ordinal))
                File.Delete(mark);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }

    private static string Head(int pid) => $"{{\"pid\":{pid},";

    private static string BootId()
    {
        try
        {
            return File.Exists(BootIdPath) ? File.ReadAllText(BootIdPath).Trim() : "";
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return "";
        }
    }
}
