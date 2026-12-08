using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Dg.Phone.Listener;

public enum HolderVerdict
{
    Ours,
    Foreign,
    Unknown,
}

public abstract record AProcessArgs;

public sealed record ProcessDead : AProcessArgs;

public sealed record ProcessUnknown : AProcessArgs;

public sealed record ProcessWords(IReadOnlyList<string> Words) : AProcessArgs;

public static partial class LockHolder
{
    private const int PosixPermission = 1;
    private const int LookupTimeoutMs = 2000;

    public static bool IsListenerArgs(IReadOnlyList<string> args)
    {
        ArgumentNullException.ThrowIfNull(args);
        return (Has(args, "phone") || Has(args, "phone-friend"))
            && (Has(args, "listen") || Has(args, "__run"));
    }

    public static AProcessArgs FromLookupText(int? status, string? stdout)
    {
        if (status != 0 || stdout is null)
            return new ProcessUnknown();
        var words = stdout.Split(
            [' ', '\t', '\r', '\n', '\v', '\f'],
            StringSplitOptions.RemoveEmptyEntries
        );
        return words.Length == 0 ? new ProcessUnknown() : new ProcessWords(words);
    }

    public static bool IsZombieStat(string stat)
    {
        var state = stat.LastIndexOf(')') + 2;
        return state < stat.Length && stat[state] == 'Z';
    }

    public static bool IsZombie(int pid, Func<int, string?>? readStat = null)
    {
        try
        {
            return (readStat ?? ReadProcStat)(pid) is { } stat && IsZombieStat(stat);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    public static bool ProcessAlive(
        int pid,
        Func<int, string?>? readStat = null,
        Func<int, bool>? alive = null
    ) => (alive ?? IsAlive)(pid) && !IsZombie(pid, readStat);

    public static bool IsAlive(int pid)
    {
        if (OperatingSystem.IsWindows())
        {
            try
            {
                using var process = Process.GetProcessById(pid);
                return !process.HasExited;
            }
            catch (Exception e) when (e is ArgumentException or InvalidOperationException)
            {
                return false;
            }
        }
        return Kill(pid, 0) == 0 || Marshal.GetLastPInvokeError() == PosixPermission;
    }

    public static AProcessArgs ReadArgs(int pid)
    {
        if (pid <= 0)
            return new ProcessUnknown();
        if (!IsAlive(pid))
            return new ProcessDead();
        if (Directory.Exists("/proc"))
            return ReadProcArgs(pid);
        return OperatingSystem.IsWindows()
            ? Lookup(
                "powershell",
                [
                    "-NoProfile",
                    "-Command",
                    $"(Get-CimInstance Win32_Process -Filter \"ProcessId={pid}\").CommandLine",
                ]
            )
            : Lookup(
                "ps",
                [
                    "-o",
                    "command=",
                    "-p",
                    pid.ToString(System.Globalization.CultureInfo.InvariantCulture),
                ]
            );
    }

    public static HolderVerdict Verdict(int pid) =>
        ReadArgs(pid) switch
        {
            ProcessDead => HolderVerdict.Foreign,
            ProcessWords words => IsListenerArgs(words.Words)
                ? HolderVerdict.Ours
                : HolderVerdict.Foreign,
            _ => HolderVerdict.Unknown,
        };

    private static AProcessArgs ReadProcArgs(int pid)
    {
        if (IsZombie(pid))
            return new ProcessDead();
        try
        {
            var raw = File.ReadAllText($"/proc/{pid}/cmdline");
            var words = raw.Split('\0', StringSplitOptions.RemoveEmptyEntries);
            return words.Length == 0 ? new ProcessUnknown() : new ProcessWords(words);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return IsAlive(pid) ? new ProcessUnknown() : new ProcessDead();
        }
    }

    private static AProcessArgs Lookup(string program, string[] arguments)
    {
        try
        {
            var info = new ProcessStartInfo(program)
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            foreach (var argument in arguments)
                info.ArgumentList.Add(argument);
            using var process = Process.Start(info);
            if (process is null)
                return new ProcessUnknown();
            var output = process.StandardOutput.ReadToEndAsync();
            if (!process.WaitForExit(LookupTimeoutMs))
            {
                process.Kill();
                return new ProcessUnknown();
            }
            return FromLookupText(process.ExitCode, output.GetAwaiter().GetResult());
        }
        catch (Exception e)
            when (e is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            return new ProcessUnknown();
        }
    }

    private static string? ReadProcStat(int pid)
    {
        try
        {
            return File.ReadAllText($"/proc/{pid}/stat");
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static bool Has(IReadOnlyList<string> args, string word)
    {
        for (var i = 0; i < args.Count; i++)
        {
            if (args[i] == word)
                return true;
        }
        return false;
    }

    [LibraryImport("libc", EntryPoint = "kill", SetLastError = true)]
    private static partial int Kill(int pid, int signal);
}
