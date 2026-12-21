using System.Diagnostics;

namespace Dg.Daemon.Tests.DgDb;

/// <summary>Runs a bun script for the interop tests and returns its stdout.</summary>
internal static class RealAge
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(60);

    public static async Task<string> RunBunAsync(string bun, IEnumerable<string> arguments, IReadOnlyDictionary<string, string> env, CancellationToken ct)
    {
        var info = new ProcessStartInfo(bun) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var arg in arguments)
            info.ArgumentList.Add(arg);
        info.Environment.Remove("DG_AGE_IDENTITY");
        foreach (var (name, value) in env)
            info.Environment[name] = value;
        using var process = Process.Start(info)!;
        var stdout = process.StandardOutput.ReadToEndAsync(ct);
        var stderr = process.StandardError.ReadToEndAsync(ct);
        await process.WaitForExitAsync(ct).WaitAsync(Limit, ct);
        Assert.True(process.ExitCode == 0, await stderr);
        return await stdout;
    }
}
