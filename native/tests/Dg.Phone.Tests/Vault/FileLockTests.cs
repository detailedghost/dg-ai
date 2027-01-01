using System.Net;
using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Vault;

public sealed class FileLockTests : IDisposable
{
    private const string Name = "test.lock";
    private const string Start = "start-a";

    private readonly string _root = Directory.CreateTempSubdirectory("dg-file-lock-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    [Fact]
    public void TryAcquire_LiveHolderPastTheStaleWindow_KeepsTheLock()
    {
        var path = Plant(Holder(), ageSeconds: 11 * 60);

        Assert.Null(FileLock.TryAcquire(_root, Name, StartedAt(Start)));
        Assert.Null(FileLock.TryAcquire(_root, Name, StartedAt(Start)));

        Assert.Equal(Holder(), File.ReadAllText(path));
    }

    [Fact]
    public void TryAcquire_PidReusedWithAnotherStartTime_TakesOver()
    {
        Plant(Holder(), ageSeconds: 0);

        FileLock.TryAcquire(_root, Name, StartedAt("start-b"));
        using var release = FileLock.TryAcquire(_root, Name, StartedAt("start-b"));

        Assert.NotNull(release);
    }

    [Fact]
    public void TryAcquire_LockIsReplacedWhileItIsJudgedStale_KeepsTheNewLockAndLeavesNoStrayFile()
    {
        var path = Plant(Holder(), ageSeconds: 0);
        var replacement = Holder(start: "start-b");
        var replaced = false;

        var first = FileLock.TryAcquire(
            _root,
            Name,
            _ =>
            {
                if (!replaced)
                {
                    replaced = true;
                    File.WriteAllText(path, replacement);
                }
                return "start-b";
            }
        );

        Assert.Null(first);
        Assert.Equal(replacement, File.ReadAllText(path));
        Assert.Equal([path, $"{path}.guard"], Directory.GetFiles(_root).Order(StringComparer.Ordinal));
    }

    [Fact]
    public void TryAcquire_LivePidWithUnreadableStartTime_KeepsTheLock()
    {
        var path = Plant(Holder(), ageSeconds: 11 * 60);

        Assert.Null(FileLock.TryAcquire(_root, Name, StartedAt(null)));
        Assert.Null(FileLock.TryAcquire(_root, Name, StartedAt(null)));

        Assert.True(File.Exists(path));
    }

    [Fact]
    public void TryAcquire_DefaultReaderWhenThisPidHasAnotherStart_TakesOver()
    {
        Plant(Holder(), ageSeconds: 0);

        FileLock.TryAcquire(_root, Name);
        using var release = FileLock.TryAcquire(_root, Name);

        Assert.NotNull(release);
    }

    [Fact]
    public void TryAcquire_DefaultReader_RecordsThisProcessStartTime()
    {
        var start = FileLock.ProcessStart(Environment.ProcessId);

        using var release = FileLock.TryAcquire(_root, Name);
        Assert.NotNull(release);

        using var document = System.Text.Json.JsonDocument.Parse(File.ReadAllText(Path.Join(_root, Name)));
        Assert.False(string.IsNullOrEmpty(start));
        Assert.Equal(start, document.RootElement.GetProperty("start").GetString());
    }

    [Fact]
    public void TryAcquire_DefaultReaderForThisProcessStart_KeepsTheLock()
    {
        var start = FileLock.ProcessStart(Environment.ProcessId)!;
        var path = Plant(Holder(start: start), ageSeconds: 11 * 60);

        Assert.Null(FileLock.TryAcquire(_root, Name));
        Assert.Null(FileLock.TryAcquire(_root, Name));

        Assert.Equal(Holder(start: start), File.ReadAllText(path));
    }

    [Fact]
    public void ProcessStart_ThisProcess_IsStable()
    {
        var first = FileLock.ProcessStart(Environment.ProcessId);
        var second = FileLock.ProcessStart(Environment.ProcessId);

        Assert.False(string.IsNullOrEmpty(first));
        Assert.Equal(first, second);
    }

    [Fact]
    public void WindowsStartTicks_UnixEpochUtc_IsInvariantTicks()
    {
        Assert.Equal("621355968000000000", FileLock.WindowsStartTicks(DateTime.UnixEpoch));
    }

    [Fact]
    public void ProcessStart_OnWindows_MatchesProcessStartTime()
    {
        Assert.SkipWhen(!OperatingSystem.IsWindows(), "Process.StartTime is the Windows reader");

        using var process = System.Diagnostics.Process.GetProcessById(Environment.ProcessId);
        Assert.Equal(FileLock.WindowsStartTicks(process.StartTime), FileLock.ProcessStart(Environment.ProcessId));
    }

    [Fact]
    public void TryAcquire_FreeLock_RecordsPidHostAndStartTime()
    {
        using var release = FileLock.TryAcquire(_root, Name, StartedAt(Start));

        using var document = System.Text.Json.JsonDocument.Parse(File.ReadAllText(Path.Join(_root, Name)));
        var root = document.RootElement;
        Assert.Equal(Environment.ProcessId, root.GetProperty("pid").GetInt32());
        Assert.Equal(Dns.GetHostName(), root.GetProperty("host").GetString());
        Assert.Equal(Start, root.GetProperty("start").GetString());
        Assert.Equal(16, root.GetProperty("id").GetString()!.Length);
    }

    [Fact]
    public void TryAcquire_TwoHoldersInARow_GivesDistinctTokens()
    {
        string first;
        using (FileLock.TryAcquire(_root, Name, StartedAt(Start)))
            first = File.ReadAllText(Path.Join(_root, Name));
        using (FileLock.TryAcquire(_root, Name, StartedAt(Start)))
            Assert.NotEqual(first, File.ReadAllText(Path.Join(_root, Name)));
    }

    [Fact]
    public void TryAcquire_DeadHolderPid_TakesOver()
    {
        Plant(Holder(pid: DeadPid()), ageSeconds: 0);

        FileLock.TryAcquire(_root, Name, StartedAt(Start));
        using var release = FileLock.TryAcquire(_root, Name, StartedAt(Start));

        Assert.NotNull(release);
    }

    [Fact]
    public void TryAcquire_UnreadableLockPastTheStaleWindow_TakesOver()
    {
        Plant("not json", ageSeconds: 60);

        FileLock.TryAcquire(_root, Name);
        using var release = FileLock.TryAcquire(_root, Name);

        Assert.NotNull(release);
    }

    [Fact]
    public void TryAcquire_FreshUnreadableLock_KeepsTheLock()
    {
        Plant("not json", ageSeconds: 0);

        Assert.Null(FileLock.TryAcquire(_root, Name));
        Assert.Null(FileLock.TryAcquire(_root, Name));
    }

    [Fact]
    public void TryAcquire_LockFromAnotherHost_WaitsForTheStaleWindow()
    {
        Plant(
            $$"""{"pid":{{DeadPid()}},"host":"{{Dns.GetHostName()}}-other","id":"x"}""",
            ageSeconds: 0
        );

        Assert.Null(FileLock.TryAcquire(_root, Name));
        Assert.Null(FileLock.TryAcquire(_root, Name));
    }

    [Fact]
    public void Release_AfterAnotherProcessTookTheFile_LeavesTheNewLock()
    {
        var release = FileLock.TryAcquire(_root, Name, StartedAt(Start))!;
        var path = Path.Join(_root, Name);
        File.WriteAllText(path, "someone else");

        release.Dispose();

        Assert.Equal("someone else", File.ReadAllText(path));
    }

    [Fact]
    public async Task WithAsync_RunningWork_HoldsTheLockThenRemovesIt()
    {
        var path = Path.Join(_root, Name);

        var seen = await FileLock.WithAsync(
            _root,
            Name,
            "busy",
            () => ValueTask.FromResult(File.Exists(path)),
            CancellationToken.None
        );

        Assert.True(seen);
        Assert.False(File.Exists(path));
    }

    [Fact]
    public void WithSync_FreeLock_RunsWorkAndReleases()
    {
        var value = FileLock.WithSync(_root, Name, "busy", () => 7);

        Assert.Equal(7, value);
        Assert.False(File.Exists(Path.Join(_root, Name)));
    }

    private string Plant(string content, int ageSeconds)
    {
        var path = Path.Join(_root, Name);
        File.WriteAllText(path, content);
        File.SetLastWriteTimeUtc(path, DateTime.UtcNow.AddSeconds(-ageSeconds));
        return path;
    }

    private static string Holder(int? pid = null, string? start = null) =>
        $$"""{"pid":{{pid ?? Environment.ProcessId}},"host":"{{Dns.GetHostName()}}","start":"{{start ?? Start}}","id":"x"}""";

    private static Func<int, string?> StartedAt(string? start) => _ => start;

    private static int DeadPid()
    {
        using var child = System.Diagnostics.Process.Start(
            new System.Diagnostics.ProcessStartInfo(OperatingSystem.IsWindows() ? "cmd" : "true", OperatingSystem.IsWindows() ? "/c exit" : "")
            {
                UseShellExecute = false,
            }
        )!;
        child.WaitForExit();
        return child.Id;
    }
}
