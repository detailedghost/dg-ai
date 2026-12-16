using Dg.Core.Process;
using Dg.Daemon.Commands.Job;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
public sealed class SystemSourceProcessesTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-source-procs-").FullName;

    public SystemSourceProcessesTests() => Assert.SkipUnless(OperatingSystem.IsLinux(), "reads /proc");

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private string Script(string body)
    {
        var path = Path.Combine(_dir, "child.sh");
        File.WriteAllText(path, $"#!/bin/sh\n{body}\n");
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return path;
    }

    private ProcessStart Build(string program) =>
        new(program, [Path.Combine(_dir, "out")]) { Cwd = _dir, Stdin = StdinMode.Inherit, Stdout = OutputMode.Inherit, Stderr = OutputMode.Inherit };

    private static int GroupOf(string stat) => int.Parse(stat[(stat.LastIndexOf(')') + 2)..].Split(' ')[2], System.Globalization.CultureInfo.InvariantCulture);

    private static bool Gone(int pid) =>
        !File.Exists($"/proc/{pid}/stat") || File.ReadAllText($"/proc/{pid}/stat") is var stat && stat[(stat.LastIndexOf(')') + 2)] == 'Z';

    private async Task<string> ReadWhenWrittenAsync(string path)
    {
        for (var tries = 0; tries < 600; tries++)
        {
            if (File.Exists(path) && File.ReadAllText(path) is { Length: > 0 } text && text.EndsWith('\n'))
                return text.Trim();
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }
        throw new TimeoutException(path);
    }

    [Fact]
    public async Task RunBuildAsync_StdinNotATerminal_StartsTheChildAsTheLeaderOfItsOwnProcessGroup()
    {
        var processes = new SystemSourceProcesses(new ChildRegistry(), stdinTerminal: false);
        var program = Script("echo $$ > \"$1.pid\"; cat /proc/$$/stat > \"$1.stat\"");

        var code = await processes.RunBuildAsync(Build(program), TestContext.Current.CancellationToken);

        Assert.Equal(0, code);
        Assert.True(processes.Grouped);
        var pid = int.Parse(File.ReadAllText(Path.Combine(_dir, "out.pid")).Trim(), System.Globalization.CultureInfo.InvariantCulture);
        Assert.Equal(pid, GroupOf(File.ReadAllText(Path.Combine(_dir, "out.stat"))));
    }

    [Fact]
    public async Task RunBuildAsync_StdinOnATerminal_KeepsTheChildInTheCallerProcessGroup()
    {
        var processes = new SystemSourceProcesses(new ChildRegistry(), stdinTerminal: true);
        var program = Script("cat /proc/$$/stat > \"$1.stat\"");

        var code = await processes.RunBuildAsync(Build(program), TestContext.Current.CancellationToken);

        Assert.Equal(0, code);
        Assert.False(processes.Grouped);
        Assert.Equal(GroupOf(File.ReadAllText("/proc/self/stat")), GroupOf(File.ReadAllText(Path.Combine(_dir, "out.stat"))));
    }

    [Fact]
    public async Task Kill_GroupedChild_EndsTheChildAndItsGrandchild()
    {
        var registry = new ChildRegistry();
        var processes = new SystemSourceProcesses(registry, stdinTerminal: false);
        var program = Script("sleep 600 &\necho $! > \"$1.child\"\nwait");

        var running = processes.RunBuildAsync(Build(program), TestContext.Current.CancellationToken).AsTask();
        var grandchild = int.Parse(await ReadWhenWrittenAsync(Path.Combine(_dir, "out.child")), System.Globalization.CultureInfo.InvariantCulture);
        var child = Assert.Single(registry.Live);
        child.Kill();
        var code = await running.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.NotEqual(0, code);
        Assert.True(child.Exited.IsCompleted);
        for (var tries = 0; tries < 200 && !Gone(grandchild); tries++)
            await Task.Delay(10, TestContext.Current.CancellationToken);
        Assert.True(Gone(grandchild));
        Assert.Empty(registry.Live);
    }

    [Fact]
    public async Task Kill_CallerGroupChildThatIgnoresSigterm_EndsTheChildWithSigkill()
    {
        var registry = new ChildRegistry();
        var processes = new SystemSourceProcesses(registry, stdinTerminal: true);
        var program = Script("trap '' TERM\necho ready > \"$1.ready\"\nwhile :; do sleep 1; done");

        var running = processes.RunBuildAsync(Build(program), TestContext.Current.CancellationToken).AsTask();
        await ReadWhenWrittenAsync(Path.Combine(_dir, "out.ready"));
        var child = Assert.Single(registry.Live);
        child.Kill();

        var code = await running.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);
        Assert.Equal(137, code);
        Assert.Empty(registry.Live);
    }

    [Fact]
    public async Task Kill_CallerGroupChildThatLoopsAndIgnoresSigterm_IsGoneWithinTheGraceAndEndsBySigkill()
    {
        var registry = new ChildRegistry();
        var processes = new SystemSourceProcesses(registry, stdinTerminal: true);
        var program = Script("trap '' TERM\necho ready > \"$1.ready\"\nwhile :; do sleep 0.1; done");

        var running = processes.RunBuildAsync(Build(program), TestContext.Current.CancellationToken).AsTask();
        await ReadWhenWrittenAsync(Path.Combine(_dir, "out.ready"));
        var child = Assert.Single(registry.Live);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        child.Kill();
        var code = await running.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);
        clock.Stop();

        Assert.Equal(128 + 9, code);
        Assert.True(clock.Elapsed < SystemSourceProcesses.KillGrace + SystemSourceProcesses.KillProbe + TimeSpan.FromSeconds(2), clock.Elapsed.ToString());
        Assert.True(clock.Elapsed >= SystemSourceProcesses.KillGrace);
    }

    [Fact]
    public async Task Kill_CallerGroupChildThatExitsOnSigterm_EndsBySigtermWithNoSigkill()
    {
        var registry = new ChildRegistry();
        var processes = new SystemSourceProcesses(registry, stdinTerminal: true);
        var program = Script("echo ready > \"$1.ready\"\nwhile :; do sleep 0.1; done");

        var running = processes.RunBuildAsync(Build(program), TestContext.Current.CancellationToken).AsTask();
        await ReadWhenWrittenAsync(Path.Combine(_dir, "out.ready"));
        var child = Assert.Single(registry.Live);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        child.Kill();
        var code = await running.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);
        clock.Stop();

        Assert.Equal(128 + 15, code);
        Assert.True(clock.Elapsed < SystemSourceProcesses.KillGrace);
    }

    [Fact]
    public async Task RunGitAsync_StdinNotATerminal_GivesTheExitCodeStdoutAndStderrOfTheGroupLeader()
    {
        var processes = new SystemSourceProcesses(new ChildRegistry(), stdinTerminal: false);
        var program = Script("echo out; echo err >&2; exit 3");

        var result = await processes.RunGitAsync(new ProcessStart(program, []) { Cwd = _dir }, TestContext.Current.CancellationToken);

        Assert.Equal(new GitResult(3, "out\n", "err\n"), result);
    }
}
