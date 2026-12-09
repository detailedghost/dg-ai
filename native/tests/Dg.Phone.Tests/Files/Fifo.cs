using System.Diagnostics;

namespace Dg.Phone.Tests.Files;

internal static class Fifo
{
    public static void Make(string path)
    {
        using var process = Process.Start(
            new ProcessStartInfo("mkfifo", [path]) { UseShellExecute = false }
        )!;
        process.WaitForExit();
        Assert.Equal(0, process.ExitCode);
    }
}
