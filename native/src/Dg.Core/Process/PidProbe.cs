using System.Globalization;

namespace Dg.Core.Process;

public static class PidProbe
{
    private const int StartTimeField = 19;
    private const int EPerm = 1;

    public static bool IsAlive(int pid)
    {
        if (pid <= 0)
            return false;
        if (OperatingSystem.IsWindows())
            return IsAliveOnWindows(pid);
        return Posix.kill(pid, 0) == 0 || System.Runtime.InteropServices.Marshal.GetLastPInvokeError() == EPerm;
    }

    public static string? StartTime(int pid)
    {
        if (!OperatingSystem.IsLinux())
            return null;
        try
        {
            var stat = File.ReadAllText(string.Create(CultureInfo.InvariantCulture, $"/proc/{pid}/stat"));
            var close = stat.LastIndexOf(')');
            if (close < 0 || close + 2 > stat.Length)
                return null;
            var fields = stat[(close + 2)..].Split(' ');
            return fields.Length > StartTimeField ? fields[StartTimeField] : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static bool IsAliveOnWindows(int pid)
    {
        try
        {
            using var process = System.Diagnostics.Process.GetProcessById(pid);
            return !process.HasExited;
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            return false;
        }
    }
}
