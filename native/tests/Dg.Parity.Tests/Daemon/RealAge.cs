using System.Diagnostics;
using Dg.Core.Paths;

namespace Dg.Parity.Tests.Daemon;

/// <summary>Finds a real age 1.4.0 or later; with DG_REQUIRE_AGE=1 a missing age fails the test instead of skipping it.</summary>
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

    public static (int Code, string Stdout, string Stderr) Run(
        string program,
        string[] args,
        IReadOnlyDictionary<string, string?> env,
        string? stdin = null
    )
    {
        var info = new ProcessStartInfo(program)
        {
            UseShellExecute = false,
            RedirectStandardInput = stdin is not null,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var arg in args)
            info.ArgumentList.Add(arg);
        info.Environment.Clear();
        foreach (var (key, value) in env)
        {
            if (value is not null)
                info.Environment[key] = value;
        }
        using var process = Process.Start(info)!;
        if (stdin is not null)
        {
            process.StandardInput.Write(stdin);
            process.StandardInput.Close();
        }
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        Assert.True(process.WaitForExit(Limit), $"{Path.GetFileName(program)} did not finish");
        return (process.ExitCode, stdout.Result, stderr.Result);
    }

    private static string? FindDirectory()
    {
        if (Environment.GetEnvironmentVariable("DG_AGE_DIR") is { Length: > 0 } configured)
            return File.Exists(Path.Combine(configured, "age")) && File.Exists(Path.Combine(configured, "age-keygen"))
                ? configured
                : null;
        var age = ExecutableLookup.Which("age");
        var keygen = ExecutableLookup.Which("age-keygen");
        return age is not null && keygen is not null ? Path.GetDirectoryName(age) : null;
    }

    private static bool IsAtLeast140(string dir)
    {
        var result = Run(Path.Combine(dir, "age"), ["--version"], new Dictionary<string, string?>());
        return result.Code == 0
            && Version.TryParse(result.Stdout.Trim().TrimStart('v'), out var version)
            && version >= new Version(1, 4, 0);
    }
}
