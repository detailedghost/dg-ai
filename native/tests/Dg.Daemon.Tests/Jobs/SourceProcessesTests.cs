using System.Runtime.InteropServices;
using Dg.Core.Process;
using Dg.Daemon.Commands.Job;
using Dg.Daemon.Jobs;
using Dg.Daemon.Tests.Commands.Job;

namespace Dg.Daemon.Tests.Jobs;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class SourceProcessesTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    private readonly string _root = Directory.CreateTempSubdirectory("dg-source-teardown-").FullName;

    public SourceProcessesTests() => Assert.SkipUnless(OperatingSystem.IsLinux(), "reads /proc");

    public void Dispose()
    {
        if (Directory.Exists(_root))
            Directory.Delete(_root, recursive: true);
    }

    private static bool Gone(int pid) =>
        !File.Exists($"/proc/{pid}/stat") || File.ReadAllText($"/proc/{pid}/stat") is var stat && stat[(stat.LastIndexOf(')') + 2)] == 'Z';

    private static async Task<string> WaitForFileAsync(string path)
    {
        for (var tries = 0; tries < 3000; tries++)
        {
            if (File.Exists(path))
                return File.ReadAllText(path).Trim();
            await Task.Delay(10, TestContext.Current.CancellationToken);
        }
        throw new TimeoutException(path);
    }

    private async Task<(int Grandchild, string Clone)> RaiseAfterTheGrandchildTouchesAsync(SourceRig rig, Func<ProcessStart, Task> run, PosixSignal signal)
    {
        var clone = Path.Combine(_root, "clone");
        Directory.CreateDirectory(clone);
        var undo = new UndoList();
        undo.Add(new RemoveTree(_root, clone));
        using var scope = new InterruptScope(rig.Host, SourceKit.AddPrefix, undo, () => "");
        var pidFile = Path.Combine(_root, "grandchild.pid");
        var running = run(SourceChildMode.Start(SourceChildMode.Tree, clone, pidFile, new ProcessStart("unused", []) { Cwd = _root }));
        var grandchild = int.Parse(await WaitForFileAsync(pidFile), System.Globalization.CultureInfo.InvariantCulture);
        await WaitForFileAsync(Path.Combine(clone, "touched"));
        Assert.False(Gone(grandchild));

        await rig.Signals.RaiseAsync(signal).AsTask().WaitAsync(Limit, TestContext.Current.CancellationToken);
        await running.WaitAsync(Limit, TestContext.Current.CancellationToken);
        return (grandchild, clone);
    }

    private static async Task AssertTornDownAsync(int grandchild, string clone, SourceRig rig)
    {
        for (var tries = 0; tries < 200 && !Gone(grandchild); tries++)
            await Task.Delay(10, TestContext.Current.CancellationToken);
        Assert.True(Gone(grandchild));
        Assert.False(Directory.Exists(clone));
        await Task.Delay(500, TestContext.Current.CancellationToken);
        Assert.False(Directory.Exists(clone));
        Assert.Empty(rig.Registry.Live);
        Assert.Equal([130], rig.Exits);
    }

    [Fact]
    public async Task Interrupt_BuildChildWithAGrandchildThatTouchesTheClone_KillsBothAndLeavesNoFolderBehind()
    {
        using var rig = new SourceRig { ThrowOnExit = false };
        var processes = new SystemSourceProcesses(rig.Registry, stdinTerminal: false);

        var (grandchild, clone) = await RaiseAfterTheGrandchildTouchesAsync(
            rig,
            async start => await processes.RunBuildAsync(start with { Stdin = StdinMode.Inherit, Stdout = OutputMode.Inherit, Stderr = OutputMode.Inherit }, TestContext.Current.CancellationToken),
            PosixSignal.SIGINT
        );

        await AssertTornDownAsync(grandchild, clone, rig);
    }

    [Fact]
    public async Task Interrupt_GitStyleChildWithCapturedStdoutAndAGrandchild_KillsBothAndLeavesNoFolderBehind()
    {
        using var rig = new SourceRig { ThrowOnExit = false };
        var processes = new SystemSourceProcesses(rig.Registry, stdinTerminal: false);
        GitResult? result = null;

        var (grandchild, clone) = await RaiseAfterTheGrandchildTouchesAsync(
            rig,
            async start => result = await processes.RunGitAsync(start, TestContext.Current.CancellationToken),
            PosixSignal.SIGINT
        );

        await AssertTornDownAsync(grandchild, clone, rig);
        Assert.NotEqual(0, result!.Code);
        Assert.Equal(SourceChildMode.Line + "\n", result.Stdout);
    }
}
