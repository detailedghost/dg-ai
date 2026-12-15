using Dg.Core.Files;
using Dg.Core.Plugins.Runtime;
using Dg.Core.Tests.Daemon;

namespace Dg.Core.Tests.Files;

public sealed class LogTailTests
{
    private static string Numbered(int count) => string.Concat(Enumerable.Range(1, count).Select(n => $"line {n}\n"));

    private static async Task<List<string>> FollowAsync(string path, LogPosition start, params Action[] steps)
    {
        var printed = new List<string>();
        using var stop = new CancellationTokenSource();
        var next = 0;
        Task Delay(TimeSpan wait, CancellationToken ct)
        {
            if (next < steps.Length)
                steps[next++]();
            else
                stop.Cancel();
            return Task.CompletedTask;
        }
        await LogTail.FollowAsync(path, start, printed.AddRange, TimeSpan.FromMilliseconds(500), Delay, stop.Token);
        return printed;
    }

    [Theory]
    [InlineData(5, new[] { "line 96", "line 97", "line 98", "line 99", "line 100" })]
    [InlineData(1, new[] { "line 100" })]
    public void Read_LongFile_GivesTheLastCountLines(long count, string[] expected)
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "service-x.log");
        File.WriteAllText(path, Numbered(100));

        var tail = LogTail.Read(path, count);

        Assert.Equal(expected, tail.Lines);
        Assert.Equal(new FileInfo(path).Length, tail.Position.Size);
    }

    [Fact]
    public void Read_ShortFileWithAHalfLine_GivesTheWholeLinesAndEndsSizeAfterTheLastNewline()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "service-x.log");
        File.WriteAllText(path, "one\ntwo\npart");

        var tail = LogTail.Read(path, 40);

        Assert.Equal(["one", "two"], tail.Lines);
        Assert.Equal(8, tail.Position.Size);
    }

    [Fact]
    public void Read_HugeCount_GivesEveryLine()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "service-x.log");
        File.WriteAllText(path, Numbered(3));

        var tail = LogTail.Read(path, long.MaxValue);

        Assert.Equal(["line 1", "line 2", "line 3"], tail.Lines);
    }

    [Fact]
    public void Read_SymlinkedLog_TakesTheInodeOfTheOpenedTarget()
    {
        if (OperatingSystem.IsWindows())
            return;
        using var home = new DaemonTestHome();
        var target = Path.Combine(home.Root, "service-x.log.1");
        var link = Path.Combine(home.Root, "service-x.log");
        File.WriteAllText(target, Numbered(2));
        File.CreateSymbolicLink(link, target);

        var tail = LogTail.Read(link, 40);

        Assert.NotEqual(0, tail.Position.Inode);
        using var opened = File.OpenHandle(target, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        Assert.Equal((long)FileIdentity.Of(opened), tail.Position.Inode);
        Assert.NotEqual((long)FileIdentity.Of(link), tail.Position.Inode);
    }

    [Fact]
    public void Read_MissingFile_ThrowsFileNotFound()
    {
        using var home = new DaemonTestHome();

        Assert.Throws<FileNotFoundException>(() => LogTail.Read(Path.Combine(home.Root, "absent.log"), 40));
    }

    [Fact]
    public async Task FollowAsync_AppendedLines_ArePrintedOnceEachAndAHalfLineWaitsForItsNewline()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "service-x.log");
        File.WriteAllText(path, "old\n");
        var start = LogTail.Read(path, 40).Position;

        var printed = await FollowAsync(path, start, () => File.AppendAllText(path, "new\npar"), () => { }, () => File.AppendAllText(path, "tial\n"));

        Assert.Equal(["new", "partial"], printed);
    }

    [Fact]
    public async Task FollowAsync_FileCutInPlace_StartsAgainAtByteZero()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "service-x.log");
        File.WriteAllText(path, Numbered(5));
        var start = LogTail.Read(path, 40).Position;

        var printed = await FollowAsync(path, start, () => File.WriteAllText(path, "after cut\n"));

        Assert.Equal(["after cut"], printed);
    }

    [Fact]
    public async Task FollowAsync_FileRotatedToANewFile_ReadsTheNewFileFromItsStart()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "service-x.log");
        File.WriteAllText(path, "old one\nold two\n");
        var start = LogTail.Read(path, 40).Position;

        var printed = await FollowAsync(
            path,
            start,
            () =>
            {
                File.Move(path, $"{path}.1");
                File.WriteAllText(path, "new one\nnew two and more\n");
            }
        );

        Assert.Equal(["new one", "new two and more"], printed);
    }

    [Fact]
    public async Task FollowAsync_MissingFileThatAppearsLater_PrintsItsLinesFromTheStart()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "service-x.log");

        var printed = await FollowAsync(path, LogPosition.Missing, () => { }, () => File.WriteAllText(path, "first\nsecond\n"));

        Assert.Equal(["first", "second"], printed);
    }

    [Fact]
    public async Task FollowAsync_MultiByteCharacterSplitAcrossWrites_IsDecodedWhole()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "service-x.log");
        File.WriteAllText(path, "");
        var start = LogTail.Read(path, 40).Position;
        var euro = "€"u8.ToArray();

        var printed = await FollowAsync(
            path,
            start,
            () => File.AppendAllBytes(path, euro[..1]),
            () => File.AppendAllBytes(path, [.. euro[1..], (byte)'\n'])
        );

        Assert.Equal(["€"], printed);
    }
}
