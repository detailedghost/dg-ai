using Dg.Phone.Hook;

namespace Dg.Phone.Tests.Hook;

public sealed class ProcessHookCommandTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-phone-hook-cmd-").FullName;
    private readonly ProcessHookCommand _command = new();

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    [Fact]
    public async Task RunAsync_ExitZero_DeliversStdinExactlyAndReturnsTrue()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        var capture = Path.Combine(_dir, "stdin");
        var payload = "{\"text\":\"q \\\" é💩\"}";

        var ok = await _command.RunAsync(
            new HookTarget(["sh", "-c", "cat > \"$0\"", capture], 5000),
            payload
        );

        Assert.True(ok);
        Assert.Equal(payload, await File.ReadAllTextAsync(capture, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task RunAsync_PayloadNeverAppearsInArgv()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        var capture = Path.Combine(_dir, "argv");

        await _command.RunAsync(new HookTarget(["sh", "-c", "echo \"$#\" > \"$0\"", capture], 5000), "secret-text");

        Assert.Equal("0", (await File.ReadAllTextAsync(capture, TestContext.Current.CancellationToken)).Trim());
    }

    [Theory]
    [InlineData("exit 1")]
    [InlineData("exit 126")]
    [InlineData("kill -9 $$")]
    public async Task RunAsync_NonZeroExitOrSignal_ReturnsFalse(string script)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");

        Assert.False(await _command.RunAsync(new HookTarget(["sh", "-c", script], 5000), "{}"));
    }

    [Fact]
    public async Task RunAsync_BackgroundChildHoldingStdout_ClosesThePipeOnReturn()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        var marker = Path.Combine(_dir, "wrote");

        await _command.RunAsync(
            new HookTarget(["sh", "-c", "(sleep 1; echo late || exit; echo yes > \"$0\") & exit 0", marker], 5000),
            "{}"
        );
        await Task.Delay(2000, TestContext.Current.CancellationToken);

        Assert.False(File.Exists(marker));
    }

    [Fact]
    public async Task RunAsync_ProgramMissing_ReturnsFalse()
    {
        Assert.False(await _command.RunAsync(new HookTarget(["dg-no-such-program-xyz"], 5000), "{}"));
    }

    [Fact]
    public async Task RunAsync_TimeoutALongTimerCannotHold_ThrowsBeforeSpawningAnything()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        var marker = Path.Combine(_dir, "spawned");

        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(async () =>
            await _command.RunAsync(new HookTarget(["sh", "-c", "touch \"$0\"", marker], 5_000_000_000), "{}")
        );

        await Task.Delay(300, TestContext.Current.CancellationToken);
        Assert.False(File.Exists(marker));
    }

    [Fact]
    public async Task RunAsync_NeverReadsStdinAndExitsEarly_StillReturnsTheExitStatus()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        var big = new string('x', 4 * 1024 * 1024);

        Assert.True(await _command.RunAsync(new HookTarget(["sh", "-c", "exit 0"], 5000), big));
    }

    [Fact]
    public async Task RunAsync_ChildOutlivesTimeout_IsKilledWithItsChildAndReturnsFalse()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        var pidFile = Path.Combine(_dir, "grandchild");

        var ok = await _command.RunAsync(
            new HookTarget(["sh", "-c", "sleep 60 & echo $! > \"$0\"; wait", pidFile], 400),
            "{}"
        );

        Assert.False(ok);
        var grandchild = int.Parse((await File.ReadAllTextAsync(pidFile, TestContext.Current.CancellationToken)).Trim());
        Assert.True(await DiesAsync(grandchild));
    }

    [Fact]
    public async Task RunAsync_ChildExitsLeavingBackgroundWriterOnThePipes_ReturnsWithinTheGrace()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "sh scripts");
        var started = DateTime.UtcNow;

        var ok = await _command.RunAsync(
            new HookTarget(["sh", "-c", "sleep 30 > /dev/null 2>&1 & exit 0"], 20_000),
            "{}"
        );

        Assert.True(ok);
        Assert.True(DateTime.UtcNow - started < TimeSpan.FromSeconds(10));
    }

    private static async Task<bool> DiesAsync(int pid)
    {
        for (var i = 0; i < 100; i++)
        {
            if (!Directory.Exists($"/proc/{pid}") || IsZombie(pid))
                return true;
            await Task.Delay(20, TestContext.Current.CancellationToken);
        }
        return false;
    }

    private static bool IsZombie(int pid)
    {
        try
        {
            var stat = File.ReadAllText($"/proc/{pid}/stat");
            return stat[(stat.LastIndexOf(')') + 2)..].StartsWith('Z');
        }
        catch (IOException)
        {
            return true;
        }
    }
}
