using System.Runtime.InteropServices;

namespace Dg.Core.Paths;

public static partial class ExecutableLookup
{
    private const int ExecuteOk = 1;
    private const int NoEntry = 2;
    private const int AccessDenied = 13;

    private static readonly string[] WindowsExtensions = [".exe", ".cmd", ".bat", ".com"];

    public static string? Which(string bin, IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(env);
        return Which(bin, env.TryGetValue("PATH", out var path) ? path : null);
    }

    public static string? Which(string bin) =>
        Which(bin, Environment.GetEnvironmentVariable("PATH"));

    private static string? Which(string bin, string? path)
    {
        ArgumentNullException.ThrowIfNull(bin);
        if (Path.GetFileName(bin).Length != bin.Length)
            return IsExecutable(bin) ? bin : null;
        if (string.IsNullOrEmpty(path))
            return null;
        foreach (var dir in path.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            var candidate = Path.Combine(dir, bin);
            if (OperatingSystem.IsWindows())
            {
                foreach (var extension in WindowsExtensions)
                {
                    if (File.Exists(candidate + extension))
                        return candidate + extension;
                }
            }
            if (IsExecutable(candidate))
                return candidate;
        }
        return null;
    }

    private static bool IsExecutable(string path)
    {
        if (!File.Exists(path))
            return false;
        if (OperatingSystem.IsWindows())
            return true;
        return EffectiveExecute(path) ?? AnyExecuteBit(path);
    }

    private static bool? EffectiveExecute(string path)
    {
        try
        {
            if (Access(path, ExecuteOk) == 0)
                return true;
            return Marshal.GetLastPInvokeError() is AccessDenied or NoEntry ? false : null;
        }
        catch (Exception failure) when (failure is DllNotFoundException or EntryPointNotFoundException)
        {
            return null;
        }
    }

    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    private static bool AnyExecuteBit(string path)
    {
        const UnixFileMode anyExecute =
            UnixFileMode.UserExecute | UnixFileMode.GroupExecute | UnixFileMode.OtherExecute;
        return (File.GetUnixFileMode(path) & anyExecute) != 0;
    }

    [LibraryImport("libc", EntryPoint = "access", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial int Access(string path, int mode);
}
