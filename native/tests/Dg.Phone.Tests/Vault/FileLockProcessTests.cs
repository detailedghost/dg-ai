using System.Net;
using System.Diagnostics;
using Dg.Phone.Tests.Store.Schema;
using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Vault;

public sealed class FileLockProcessTests : IAsyncLifetime
{
    private const string Name = "test.lock";
    private const int Lanes = 6;
    private const int Turns = 4;

    private readonly string _root = Directory.CreateTempSubdirectory("dg-lock-processes-").FullName;
    private readonly List<Process> _children = [];

    public ValueTask InitializeAsync() => ValueTask.CompletedTask;

    public async ValueTask DisposeAsync()
    {
        foreach (var child in _children)
        {
            if (!child.HasExited)
                child.Kill();
            await child.WaitForExitAsync();
            child.Dispose();
        }
        Directory.Delete(_root, recursive: true);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task TryAcquire_SlowProcessMovesALockItJudgedStaleBeforeTwoOthersCame_GivesOneOwner(bool bunBreaks, bool bunHolds)
    {
        PlantDeadLock();
        Start(bunBreaks, "break", "slow");
        await WaitForAsync("slow.before");
        Start(bunHolds, "hold", "first");
        var first = await WaitForAsync("first.owner", "first.refused");
        Signal("slow.before.go");
        await WaitForAsync("slow.after", "slow.done");
        Start(!bunHolds && bunBreaks, "hold", "second");
        var second = await WaitForAsync("second.owner", "second.refused");
        Signal("slow.after.go");
        await WaitForAsync("slow.done");

        Assert.False(first == "first.owner" && second == "second.owner");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TryAcquire_ProcessesTakeTurnsAndExitWithoutARelease_NeverHasTwoOwners(bool mixed)
    {
        await Task.WhenAll(
            Enumerable
                .Range(0, Lanes)
                .Select(async lane =>
                {
                    for (var turn = 0; turn < Turns; turn++)
                    {
                        var child = Start(mixed && lane % 2 == 0, "crash", $"lane-{lane}");
                        await child.WaitForExitAsync(TestContext.Current.CancellationToken);
                        Assert.Equal(0, child.ExitCode);
                    }
                })
        );

        Assert.Empty(Directory.GetFiles(_root, "overlap*"));
        Assert.False(File.Exists(Path.Join(_root, "overlaps")));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task TryAcquire_OwnerIsKilled_TheNextCallerTakesTheLock(bool bun)
    {
        var owner = Start(bun, "hold", "owner");
        Assert.Equal("owner.owner", await WaitForAsync("owner.owner", "owner.refused"));
        Assert.Null(FileLock.TryAcquire(_root, Name));

        owner.Kill();
        await owner.WaitForExitAsync(TestContext.Current.CancellationToken);
        FileLock.TryAcquire(_root, Name)?.Dispose();
        using var release = FileLock.TryAcquire(_root, Name);

        Assert.NotNull(release);
    }

    private Process Start(bool bun, string mode, string label)
    {
        var info = new ProcessStartInfo { UseShellExecute = false, RedirectStandardOutput = true };
        if (bun)
        {
            var program = PhoneSchemaBunInteropTests.FindBun();
            Assert.SkipWhen(program is null, "bun is not installed");
            info.FileName = program!;
            info.ArgumentList.Add(ChildScript());
        }
        else
        {
            info.FileName = Path.Join(AppContext.BaseDirectory, OperatingSystem.IsWindows() ? "Dg.Phone.Tests.exe" : "Dg.Phone.Tests");
            info.ArgumentList.Add(LockChild.Marker);
        }
        foreach (var argument in (string[])[_root, Name, mode, label])
            info.ArgumentList.Add(argument);
        var child = Process.Start(info)!;
        lock (_children)
            _children.Add(child);
        return child;
    }

    private static string ChildScript() =>
        Path.GetFullPath(
            Path.Join(Path.GetDirectoryName(PhoneSchemaBunInteropTests.DbModule()), "..", "..", "__tests__", "phone", "lock-child.ts")
        );

    private void Signal(string file) => File.WriteAllText(Path.Join(_root, file), "");

    private async Task<string> WaitForAsync(params string[] files)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        limit.CancelAfter(TimeSpan.FromSeconds(60));
        while (true)
        {
            foreach (var file in files)
            {
                if (File.Exists(Path.Join(_root, file)))
                    return file;
            }
            await Task.Delay(5, limit.Token);
        }
    }

    private void PlantDeadLock()
    {
        using var child = Process.Start(
            new ProcessStartInfo(OperatingSystem.IsWindows() ? "cmd" : "true", OperatingSystem.IsWindows() ? "/c exit" : "") { UseShellExecute = false }
        )!;
        child.WaitForExit();
        File.WriteAllText(
            Path.Join(_root, Name),
            $$"""{"pid":{{child.Id}},"host":"{{Dns.GetHostName()}}","id":"dead"}"""
        );
    }
}
