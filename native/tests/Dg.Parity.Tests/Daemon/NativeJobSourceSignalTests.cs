using System.Diagnostics;
using System.Text.Json;
using Dg.Parity.Tests.Harness;
using static Dg.Parity.Tests.Daemon.JobVerbRig;

namespace Dg.Parity.Tests.Daemon;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class NativeJobSourceSignalTests
{
    private sealed record Stopped(int Code, string Stdout, string Stderr);

    private static Task<Stopped> SignalDuringGitAsync(NativeHome home, string gitBody, string marker, string signal)
    {
        var bin = Directory.CreateDirectory(Path.Combine(home.Root, "fake-bin")).FullName;
        var git = Path.Combine(bin, "git");
        File.WriteAllText(git, $"#!/bin/sh\n{gitBody}\n");
        File.SetUnixFileMode(git, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return SignalDuringAsync(home, "file:///nowhere/r.git", $"{bin}:/usr/bin:/bin", marker, signal);
    }

    private static async Task<Stopped> SignalDuringAsync(NativeHome home, string url, string path, string marker, string signal)
    {
        var env = EnvOf(home, NativeHome.FreePort(), native: true, ("PATH", path));
        var info = new ProcessStartInfo(home.Install)
        {
            WorkingDirectory = home.Root,
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var arg in (string[])["job", "add", "--yes", "--name", "src", url])
            info.ArgumentList.Add(arg);
        info.Environment.Clear();
        foreach (var (key, value) in env)
            info.Environment[key] = value;
        using var child = Process.Start(info)!;
        child.StandardInput.Close();
        var stdout = child.StandardOutput.ReadToEndAsync(TestContext.Current.CancellationToken);
        var stderr = child.StandardError.ReadToEndAsync(TestContext.Current.CancellationToken);
        try
        {
            var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(30);
            while (!File.Exists(marker) && !child.HasExited && DateTime.UtcNow < deadline)
                await Task.Delay(20, TestContext.Current.CancellationToken);
            if (!File.Exists(marker))
                Assert.Fail($"the fake git did not start: {await stderr}");

            using (var kill = Process.Start("kill", [$"-{signal}", child.Id.ToString(System.Globalization.CultureInfo.InvariantCulture)])!)
                await kill.WaitForExitAsync(TestContext.Current.CancellationToken);
            await child.WaitForExitAsync(TestContext.Current.CancellationToken).WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);
        }
        finally
        {
            if (!child.HasExited)
                child.Kill(entireProcessTree: true);
        }
        return new Stopped(child.ExitCode, await stdout, await stderr);
    }

    private static bool Gone(int pid) =>
        !File.Exists($"/proc/{pid}/stat") || File.ReadAllText($"/proc/{pid}/stat") is var stat && stat[(stat.LastIndexOf(')') + 2)] == 'Z';

    private static readonly (string Key, string Value)[] GitEnv =
    [
        ("GIT_AUTHOR_NAME", "bot"), ("GIT_AUTHOR_EMAIL", "bot@example.invalid"), ("GIT_AUTHOR_DATE", "2026-01-01T00:00:00Z"),
        ("GIT_COMMITTER_NAME", "bot"), ("GIT_COMMITTER_EMAIL", "bot@example.invalid"), ("GIT_COMMITTER_DATE", "2026-01-01T00:00:00Z"),
        ("GIT_CONFIG_GLOBAL", "/dev/null"), ("GIT_CONFIG_NOSYSTEM", "1"),
    ];

    private static void Git(string cwd, params string[] args)
    {
        var info = new ProcessStartInfo("git") { WorkingDirectory = cwd, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var arg in args)
            info.ArgumentList.Add(arg);
        foreach (var (key, value) in GitEnv)
            info.Environment[key] = value;
        using var process = Process.Start(info)!;
        process.StandardOutput.ReadToEnd();
        process.WaitForExit();
        Assert.Equal(0, process.ExitCode);
    }

    private static string MakeRepoWithShBuild(NativeHome home, string marker)
    {
        var dir = Directory.CreateDirectory(Path.Combine(home.Root, "repo")).FullName;
        Git(dir, "init", "-b", "main");
        Directory.CreateDirectory(Path.Combine(dir, "bin"));
        File.WriteAllText(Path.Combine(dir, "bin", "run"), "#!/bin/sh\nexec sleep 600\n");
        File.SetUnixFileMode(Path.Combine(dir, "bin", "run"), (UnixFileMode)Convert.ToInt32("755", 8));
        var script = $"sleep 600 & echo \"$$ $!\" > '{marker}.tmp'; mv '{marker}.tmp' '{marker}'; wait";
        var package = new System.Text.Json.Nodes.JsonObject
        {
            ["name"] = "fixture",
            ["dg"] = new System.Text.Json.Nodes.JsonObject
            {
                ["jobs"] = new System.Text.Json.Nodes.JsonObject { ["bot"] = new System.Text.Json.Nodes.JsonObject { ["argv"] = new System.Text.Json.Nodes.JsonArray("./bin/run"), ["continuous"] = true } },
                ["build"] = new System.Text.Json.Nodes.JsonArray("sh", "-c", script),
            },
        };
        File.WriteAllText(Path.Combine(dir, "package.json"), package.ToJsonString());
        Git(dir, "add", "-A");
        Git(dir, "commit", "-m", "fixture");
        return dir;
    }

    [Theory]
    [InlineData("INT", 130)]
    [InlineData("TERM", 143)]
    [InlineData("HUP", 129)]
    public async Task JobAdd_SignalDuringAShBuildWithABackgroundGrandchild_KillsTheWholeGroupAndLeavesNothing(string signal, int code)
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        SeedConfig(home);
        var marker = Path.Combine(home.Root, "build-started");
        var repo = MakeRepoWithShBuild(home, marker);

        var stopped = await SignalDuringAsync(home, $"file://{repo}", "/usr/bin:/bin", marker, signal);

        Assert.Equal(code, stopped.Code);
        var pids = File.ReadAllText(marker).Trim().Split(' ').Select(word => int.Parse(word, System.Globalization.CultureInfo.InvariantCulture)).ToArray();
        Assert.Equal(2, pids.Length);
        foreach (var pid in pids)
        {
            for (var tries = 0; tries < 200 && !Gone(pid); tries++)
                await Task.Delay(10, TestContext.Current.CancellationToken);
            Assert.True(Gone(pid), $"process {pid} of the build group is still alive");
        }
        Assert.DoesNotContain("added jobs", stopped.Stdout);
        Assert.False(Path.Exists(Path.Combine(home.Paths.JobsDir, "src")), "clone folder");
        Assert.Empty(Directory.Exists(home.Paths.JobsDir) ? Directory.GetFileSystemEntries(home.Paths.JobsDir) : []);
        Assert.False(Path.Exists(Path.Combine(home.Paths.JobStateRoot, "bot")), "state folder");
        Assert.False(File.Exists(home.Paths.JobSourcesPath) && JsonDocument.Parse(File.ReadAllText(home.Paths.JobSourcesPath)).RootElement.TryGetProperty("src", out _));
        Assert.Equal("{}", JsonDocument.Parse(ConfigText(home)).RootElement.GetProperty("jobs").GetRawText());
    }

    [Theory]
    [InlineData("INT", 130)]
    [InlineData("TERM", 143)]
    [InlineData("HUP", 129)]
    public async Task JobAdd_SignalToTheNativeProcessDuringTheClone_ExitsWithTheSignalCodeAndLeavesNothing(string signal, int code)
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        SeedConfig(home);
        var marker = Path.Combine(home.Root, "git-started");

        var stopped = await SignalDuringGitAsync(home, $"touch '{marker}'\nexec sleep 600", marker, signal);

        Assert.Equal(code, stopped.Code);
        Assert.DoesNotContain("added jobs", stopped.Stdout);
        Assert.False(Path.Exists(Path.Combine(home.Paths.JobsDir, "src")), "clone folder");
        Assert.False(Path.Exists(Path.Combine(home.Paths.JobStateRoot, "bot")), "state folder");
        Assert.False(File.Exists(home.Paths.JobSourcesPath) && JsonDocument.Parse(File.ReadAllText(home.Paths.JobSourcesPath)).RootElement.TryGetProperty("src", out _));
        Assert.Equal("{}", JsonDocument.Parse(ConfigText(home)).RootElement.GetProperty("jobs").GetRawText());
    }

    [Fact]
    public async Task JobAdd_SignalDuringACloneWithNoTerminal_EndsTheGrandchildOfGitToo()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        SeedConfig(home);
        var marker = Path.Combine(home.Root, "git-started");

        var stopped = await SignalDuringGitAsync(home, $"sleep 600 &\necho $! > '{marker}.tmp'\nmv '{marker}.tmp' '{marker}'\nwait", marker, "INT");

        Assert.Equal(130, stopped.Code);
        var grandchild = int.Parse(File.ReadAllText(marker).Trim(), System.Globalization.CultureInfo.InvariantCulture);
        for (var tries = 0; tries < 200 && !Gone(grandchild); tries++)
            await Task.Delay(10, TestContext.Current.CancellationToken);
        Assert.True(Gone(grandchild), "the sleep that the fake git started is still alive");
    }

    [Fact]
    public async Task JobAdd_SignalWhoseRollbackFails_PrintsTheRollbackFailureLineAndExitsWithTheSignalCode()
    {
        Linux();
        Assert.SkipWhen(Environment.UserName == "root", "root ignores the folder mode");
        using var home = new NativeHome();
        Stamp(home);
        SeedConfig(home);
        var marker = Path.Combine(home.Root, "git-started");
        var jobsDir = home.Paths.JobsDir;
        var cloneDir = Path.Combine(jobsDir, "src");
        Stopped stopped;
        try
        {
            stopped = await SignalDuringGitAsync(home, $"chmod 500 '{jobsDir}'\ntouch '{marker}'\nexec sleep 600", marker, "INT");
        }
        finally
        {
            File.SetUnixFileMode(jobsDir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        Assert.Equal(130, stopped.Code);
        var line = Assert.Single(stopped.Stderr.Split('\n'), text => text.Contains("the rollback also failed", StringComparison.Ordinal));
        Assert.StartsWith("job add: interrupted; the rollback also failed: ", line);
        Assert.EndsWith($" — check {home.Paths.DaemonConfigPath} and {home.Paths.JobSourcesPath}; the clone stays at {cloneDir}", line);
        Assert.True(Directory.Exists(cloneDir));
    }
}
