using System.Text;
using Dg.Phone.Files;

namespace Dg.Phone.Tests.Files;

public sealed class ProcessWormholeSpawnerTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-wormhole-proc-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private string Script(string body)
    {
        var path = Path.Join(_dir, "fake-wormhole");
        File.WriteAllText(path, $"#!/bin/sh\n{body}\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return path;
    }

    private static async Task<(string Output, int? Exit)> RunAsync(IWormholeChild child, string? input = null)
    {
        var output = new StringBuilder();
        child.Pump(chunk =>
        {
            lock (output)
                output.Append(chunk);
        });
        if (input is not null)
            child.Write(input);
        var exit = await child.ExitedAsync.WaitAsync(TimeSpan.FromSeconds(10));
        lock (output)
            return (output.ToString(), exit);
    }

    [Fact]
    public async Task Start_Script_RunsWithAnEmptyEnvironmentInTheGivenDirectory()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var path = Script("printf 'cwd=%s\\n' \"$(pwd -P)\"; printf 'args=%s\\n' \"$*\"; printf 'home=%s\\n' \"$HOME\"");
        var work = Directory.CreateDirectory(Path.Join(_dir, "work")).FullName;

        using var child = ProcessWormholeSpawner.Instance.Start(new WormholeStart(path, ["receive", "--hide-progress"], work, "linux"));
        var (output, exit) = await RunAsync(child);

        Assert.Equal(0, exit);
        Assert.Contains(output.Split('\n'), line => line.StartsWith("cwd=") && line.EndsWith(Path.GetFullPath(work)));
        Assert.Contains("args=receive --hide-progress", output);
        Assert.Contains("home=\n", output);
    }

    [Fact]
    public async Task Write_Line_ReachesTheChildAndItsReplyIsPumped()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var path = Script("printf 'Enter: '; read code; printf 'got %s\\n' \"$code\"");

        using var child = ProcessWormholeSpawner.Instance.Start(new WormholeStart(path, [], null, "linux"));
        var (output, exit) = await RunAsync(child, "1-abc\n");

        Assert.Equal(0, exit);
        Assert.Equal("Enter: got 1-abc\n", output);
    }

    [Fact]
    public async Task Kill_RunningChild_EndsItAndItsTree()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var path = Script("sleep 30 & wait");

        using var child = ProcessWormholeSpawner.Instance.Start(new WormholeStart(path, [], null, "linux"));
        child.Pump(static _ => { });
        await Task.Delay(200, TestContext.Current.CancellationToken);
        child.Kill();

        Assert.NotEqual(0, await child.ExitedAsync.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Write_AfterExit_DoesNotThrow()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var path = Script("exit 3");

        using var child = ProcessWormholeSpawner.Instance.Start(new WormholeStart(path, [], null, "linux"));
        var (_, exit) = await RunAsync(child);
        child.Write("late\n");

        Assert.Equal(3, exit);
    }

    [Fact]
    public async Task Start_ProgramMissing_ReturnsAChildThatExitedWithoutACode()
    {
        using var child = ProcessWormholeSpawner.Instance.Start(
            new WormholeStart(Path.Join(_dir, "no-such-wormhole"), ["receive"], null, "linux")
        );
        child.Pump(static _ => { });
        child.Write("1-abc\n");
        child.Kill();

        Assert.Null(await child.ExitedAsync.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Start_WorkingDirectoryMissing_ReturnsAChildThatExitedWithoutACode()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var path = Script("exit 0");

        using var child = ProcessWormholeSpawner.Instance.Start(
            new WormholeStart(path, [], Path.Join(_dir, "no-such-dir"), "linux")
        );

        Assert.Null(await child.ExitedAsync.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));
    }
}
