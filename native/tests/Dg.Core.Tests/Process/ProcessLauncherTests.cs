using System.Diagnostics;
using System.Text;
using Dg.Core.Process;

namespace Dg.Core.Tests.Process;

public sealed class ProcessLauncherTests
{
    private static readonly TimeSpan Wait = TimeSpan.FromSeconds(20);

    [Fact]
    public async Task StartGroup_ChildWritesStdout_ReadsToEndAndReportsExitCode()
    {
        using var cts = new CancellationTokenSource(Wait);
        using var group = ProcessLauncher.StartGroup(ChildProcesses.Start(ChildProcesses.Echo));

        var stdout = await ReadToEndAsync(group.Stdout, cts.Token);
        var exit = await group.WaitForExitAsync(cts.Token);

        Assert.Equal(ChildProcesses.StdoutLine + "\n", stdout);
        Assert.Equal(ChildProcesses.EchoExitCode, exit);
    }

    [Fact]
    public async Task StartGroup_Cwd_IsTheChildWorkingDirectory()
    {
        var dir = Directory.CreateTempSubdirectory("dg-launcher-cwd-");
        try
        {
            using var cts = new CancellationTokenSource(Wait);
            using var group = ProcessLauncher.StartGroup(ChildProcesses.Start(ChildProcesses.Cwd, dir.FullName));

            var stdout = await ReadToEndAsync(group.Stdout, cts.Token);
            await group.WaitForExitAsync(cts.Token);

            Assert.Equal(dir.Name, Path.GetFileName(stdout.Trim()));
        }
        finally
        {
            dir.Delete(recursive: true);
        }
    }

    [Fact]
    public void StartGroup_ProgramMissing_ThrowsProcessLaunchException()
    {
        var start = new ProcessStart(Path.Combine(Path.GetTempPath(), "dg-no-such-program-" + Guid.NewGuid().ToString("N")), []);

        Assert.Throws<ProcessLaunchException>(() => ProcessLauncher.StartGroup(start));
    }

    [Fact]
    public async Task KillTree_GroupWithGrandchild_LeavesNoProcessOfTheGroupAlive()
    {
        using var cts = new CancellationTokenSource(Wait);
        using var group = ProcessLauncher.StartGroup(ChildProcesses.Start(ChildProcesses.Tree));
        using var reader = new StreamReader(group.Stdout, Encoding.UTF8);
        var grandchild = int.Parse(
            (await reader.ReadLineAsync(cts.Token))!.Substring(ChildProcesses.GrandchildKey.Length),
            System.Globalization.CultureInfo.InvariantCulture
        );
        Assert.True(ProcessLiveness.IsAlive(group.Pid));
        Assert.True(ProcessLiveness.IsAlive(grandchild));

        ProcessLauncher.KillTree(group.Pid, TimeSpan.FromSeconds(5));

        Assert.True(await ProcessLiveness.BecomesDeadAsync(group.Pid, Wait));
        Assert.True(await ProcessLiveness.BecomesDeadAsync(grandchild, Wait));
    }

    [Fact]
    public async Task KillTree_ChildHonorsTerm_ReturnsBeforeGraceElapses()
    {
        using var cts = new CancellationTokenSource(Wait);
        using var group = ProcessLauncher.StartGroup(ChildProcesses.Start(ChildProcesses.Sleep));
        var grace = TimeSpan.FromSeconds(10);
        var clock = Stopwatch.StartNew();

        ProcessLauncher.KillTree(group.Pid, grace, TimeSpan.FromMilliseconds(20));

        Assert.True(clock.Elapsed < grace);
        Assert.True(await ProcessLiveness.BecomesDeadAsync(group.Pid, Wait));
    }

    [Fact]
    public async Task KillTree_ChildIgnoresTerm_IsKilledOnlyAfterGrace()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "taskkill /F ends the tree at once; no term grace applies");
        using var cts = new CancellationTokenSource(Wait);
        using var group = ProcessLauncher.StartGroup(ChildProcesses.Start(ChildProcesses.IgnoreTerm));
        using var reader = new StreamReader(group.Stdout, Encoding.UTF8);
        Assert.Equal(ChildProcesses.ReadyLine, await reader.ReadLineAsync(cts.Token));
        var grace = TimeSpan.FromMilliseconds(400);
        var clock = Stopwatch.StartNew();

        ProcessLauncher.KillTree(group.Pid, grace, TimeSpan.FromMilliseconds(20));

        Assert.True(clock.Elapsed >= grace - TimeSpan.FromMilliseconds(50));
        Assert.True(await ProcessLiveness.BecomesDeadAsync(group.Pid, Wait));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(0)]
    [InlineData(-1)]
    public void KillTree_PidAtOrBelowOne_Throws(int pid)
    {
        Assert.ThrowsAny<ArgumentException>(() => ProcessLauncher.KillTree(pid, TimeSpan.FromMilliseconds(100)));
    }

    [Fact]
    public async Task StartDetached_CallerStdoutPipe_ReachesEndOfFileWhileChildStillRuns()
    {
        var (program, leading) = ChildProcesses.SelfCommand();
        var info = new ProcessStartInfo(program) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var argument in (string[])[.. leading, ChildProcesses.Flag, ChildProcesses.DetachParent])
            info.ArgumentList.Add(argument);
        using var caller = System.Diagnostics.Process.Start(info)!;
        using var cts = new CancellationTokenSource(Wait);
        var stderr = caller.StandardError.ReadToEndAsync(cts.Token);

        var stdout = await caller.StandardOutput.ReadToEndAsync(cts.Token);
        await stderr;
        await caller.WaitForExitAsync(cts.Token);

        var pid = int.Parse(stdout.Trim()[ChildProcesses.PidKey.Length..], System.Globalization.CultureInfo.InvariantCulture);
        try
        {
            Assert.True(ProcessLiveness.IsAlive(pid));
        }
        finally
        {
            ProcessLauncher.KillTree(pid, TimeSpan.FromSeconds(2));
        }
    }

    [Fact]
    public async Task StartDetached_Child_LeadsItsOwnSession()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "session ids are read from /proc");
        var pid = ProcessLauncher.StartDetached(ChildProcesses.Start(ChildProcesses.Sleep));
        try
        {
            Assert.True(ProcessLiveness.IsAlive(pid));
            Assert.Equal(pid, ProcessLiveness.SessionId(pid));
        }
        finally
        {
            ProcessLauncher.KillTree(pid, TimeSpan.FromSeconds(2));
        }
        Assert.True(await ProcessLiveness.BecomesDeadAsync(pid, Wait));
    }

    [Fact]
    public async Task StartGroup_RealSinks_RouteChildStdoutAndStderrToTheirOwnStreams()
    {
        using var cts = new CancellationTokenSource(Wait);
        using var group = ProcessLauncher.StartGroup(ChildProcesses.Start(ChildProcesses.Echo));

        var stdout = ReadToEndAsync(group.Stdout, cts.Token);
        var stderr = ReadToEndAsync(group.Stderr, cts.Token);
        await group.WaitForExitAsync(cts.Token);

        Assert.Equal(ChildProcesses.StdoutLine + "\n", await stdout);
        Assert.Equal(ChildProcesses.StderrLine + "\n", await stderr);
    }

    [Fact]
    public async Task StartGroup_StdinText_ReachesTheChild()
    {
        const string text = "line one\nline two é";
        using var cts = new CancellationTokenSource(Wait);
        using var group = ProcessLauncher.StartGroup(
            ChildProcesses.Start(ChildProcesses.Stdin) with { Stdin = StdinMode.Text, StdinText = text }
        );

        var stdout = await ReadToEndAsync(group.Stdout, cts.Token);
        await group.WaitForExitAsync(cts.Token);

        Assert.Equal(text, stdout);
    }

    [Theory]
    [InlineData(StdinMode.Null)]
    [InlineData(StdinMode.Empty)]
    public async Task StartGroup_StdinWithoutText_ChildSeesEndOfFile(StdinMode mode)
    {
        using var cts = new CancellationTokenSource(Wait);
        using var group = ProcessLauncher.StartGroup(ChildProcesses.Start(ChildProcesses.Stdin) with { Stdin = mode });

        var stdout = await ReadToEndAsync(group.Stdout, cts.Token);
        var exit = await group.WaitForExitAsync(cts.Token);

        Assert.Equal("", stdout);
        Assert.Equal(0, exit);
    }

    [Fact]
    public async Task StartGroup_ReplacementEnvironment_DropsInheritedVariables()
    {
        Environment.SetEnvironmentVariable("DG_CHILD_INHERITED", "leaked");
        try
        {
            var inherited = ChildProcesses.Start(ChildProcesses.Env);
            var replaced = inherited with
            {
                Environment = new Dictionary<string, string?>
                {
                    [ChildProcesses.EnvKey] = "set",
                    ["PATH"] = Environment.GetEnvironmentVariable("PATH"),
                    ["DOTNET_ROOT"] = Environment.GetEnvironmentVariable("DOTNET_ROOT"),
                    ["HOME"] = Environment.GetEnvironmentVariable("HOME"),
                },
            };
            using var cts = new CancellationTokenSource(Wait);

            using var withInherit = ProcessLauncher.StartGroup(inherited);
            var inheritedOut = await ReadToEndAsync(withInherit.Stdout, cts.Token);
            using var withReplace = ProcessLauncher.StartGroup(replaced);
            var replacedOut = await ReadToEndAsync(withReplace.Stdout, cts.Token);

            Assert.Equal($"{ChildProcesses.EnvAbsent}|leaked", inheritedOut);
            Assert.Equal($"set|{ChildProcesses.EnvAbsent}", replacedOut);
        }
        finally
        {
            Environment.SetEnvironmentVariable("DG_CHILD_INHERITED", null);
        }
    }

    [Fact]
    public async Task StartGroup_FileOutput_WritesChildStdoutToTheFile()
    {
        var dir = Directory.CreateTempSubdirectory("dg-launcher-file-");
        try
        {
            var path = Path.Combine(dir.FullName, "out.txt");
            using var cts = new CancellationTokenSource(Wait);
            using var group = ProcessLauncher.StartGroup(
                ChildProcesses.Start(ChildProcesses.Echo) with { Stdout = OutputMode.File, StdoutFile = path }
            );

            var exit = await group.WaitForExitAsync(cts.Token);

            Assert.Equal(ChildProcesses.EchoExitCode, exit);
            Assert.Equal(ChildProcesses.StdoutLine + "\n", await File.ReadAllTextAsync(path, cts.Token));
        }
        finally
        {
            dir.Delete(recursive: true);
        }
    }

    [Fact]
    public void StartGroup_FileOutputWithoutPath_ThrowsProcessLaunchException()
    {
        var start = ChildProcesses.Start(ChildProcesses.Echo) with { Stdout = OutputMode.File };

        Assert.Throws<ProcessLaunchException>(() => ProcessLauncher.StartGroup(start));
    }

    [Fact]
    public async Task KillTree_GroupAlreadyExited_ReturnsWithoutError()
    {
        using var cts = new CancellationTokenSource(Wait);
        using var group = ProcessLauncher.StartGroup(ChildProcesses.Start(ChildProcesses.Echo));
        await ReadToEndAsync(group.Stdout, cts.Token);
        await group.WaitForExitAsync(cts.Token);
        var clock = Stopwatch.StartNew();

        ProcessLauncher.KillTree(group.Pid, TimeSpan.FromSeconds(5));

        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(2));
    }

    [Theory]
    [InlineData]
    [InlineData("--dg-child")]
    [InlineData("--dg-setsid-exec")]
    [InlineData("--dg-setsid-exec", "group")]
    [InlineData("version", "--dg-setsid-exec", "group", "true")]
    public void SetsidWord_NotAWordInvocation_ReturnsNull(params string[] args)
    {
        Assert.Null(SetsidWord.TryRun(args));
    }

    private static async Task<string> ReadToEndAsync(Stream stream, CancellationToken ct)
    {
        using var reader = new StreamReader(stream, Encoding.UTF8);
        return await reader.ReadToEndAsync(ct);
    }
}
