using System.ComponentModel;
using System.Diagnostics;
using Dg.Core.Paths;

namespace Dg.Phone.Listener;

internal static class SystemTool
{
    private const int TimeoutMs = 2000;

    public static string? Capture(string program, string[] arguments)
    {
        ArgumentNullException.ThrowIfNull(program);
        ArgumentNullException.ThrowIfNull(arguments);
        if (ExecutableLookup.Which(program) is not { } resolved)
            return null;
        try
        {
            var info = new ProcessStartInfo(Path.GetFullPath(resolved))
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
                return null;
            var output = process.StandardOutput.ReadToEndAsync();
            if (!process.WaitForExit(TimeoutMs))
            {
                process.Kill();
                return null;
            }
            return process.ExitCode == 0 ? output.GetAwaiter().GetResult() : null;
        }
        catch (Exception e) when (e is Win32Exception or InvalidOperationException)
        {
            return null;
        }
    }
}
