using System.Diagnostics;
using Dg.Core.Paths;

namespace Dg.Daemon.Tests.DgDb;

/// <summary>Finds a real age 1.4.0 or later and a bun for the interop tests; with DG_REQUIRE_AGE=1 a missing age fails the test instead of skipping it.</summary>
internal static class RealAge
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(60);

    public static string Require()
    {
        var dir = FindDirectory();
        if (dir is not null && IsAtLeast140(dir))
            return dir;
        if (Environment.GetEnvironmentVariable("DG_REQUIRE_AGE") == "1")
            Assert.Fail("DG_REQUIRE_AGE=1 but no age 1.4.0 or later was found; set DG_AGE_DIR or put age 1.4.0 on PATH");
        Assert.Skip("age 1.4.0 or later is not installed");
        return "";
    }

    public static string? Bun() =>
        (Environment.GetEnvironmentVariable("PATH") ?? "")
            .Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries)
            .Select(dir => Path.Combine(dir, "bun"))
            .FirstOrDefault(File.Exists);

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

    private static string? FindDirectory()
    {
        if (Environment.GetEnvironmentVariable("DG_AGE_DIR") is { Length: > 0 } configured)
            return File.Exists(Path.Combine(configured, "age")) && File.Exists(Path.Combine(configured, "age-keygen")) ? configured : null;
        var age = ExecutableLookup.Which("age");
        var keygen = ExecutableLookup.Which("age-keygen");
        return age is not null && keygen is not null ? Path.GetDirectoryName(age) : null;
    }

    private static bool IsAtLeast140(string dir)
    {
        var info = new ProcessStartInfo(Path.Combine(dir, "age"), "--version") { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
        using var process = Process.Start(info)!;
        var stdout = process.StandardOutput.ReadToEnd();
        return process.WaitForExit(Limit) && process.ExitCode == 0 && Version.TryParse(stdout.Trim().TrimStart('v'), out var version) && version >= new Version(1, 4, 0);
    }
}
