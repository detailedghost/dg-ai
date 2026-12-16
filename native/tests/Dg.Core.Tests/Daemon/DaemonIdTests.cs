using System.Runtime.Versioning;
using System.Text;
using Dg.Core.Daemon;

namespace Dg.Core.Tests.Daemon;

public sealed class DaemonIdTests
{
    private const string File = "handle/secret-files.json";

    public static TheoryData<string> RowNames() => DaemonFixtures.RowNames(File, "daemonId");

    [Theory]
    [MemberData(nameof(RowNames))]
    public void Ensure_FileWrittenByBun_AdoptsTheBunValueAndKeepsTheFile(string name)
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        var row = DaemonFixtures.Row(File, name, "daemonId");
        var content = Encoding.UTF8.GetBytes(row.GetProperty("content").GetString()!);
        System.IO.File.WriteAllBytes(DaemonId.PathFor(home.Paths), content);

        var id = DaemonId.Ensure(home.Paths);

        Assert.Equal(row.Text("expected"), id);
        Assert.Equal(content, System.IO.File.ReadAllBytes(DaemonId.PathFor(home.Paths)));
    }

    [Fact]
    public void Ensure_NoFile_MintsAnId43CharactersOfTheBase64UrlAlphabet()
    {
        using var home = new DaemonTestHome();

        var id = DaemonId.Ensure(home.Paths);

        Assert.Matches("^[A-Za-z0-9_-]{43}$", id);
        Assert.Equal(id, System.IO.File.ReadAllText(DaemonId.PathFor(home.Paths)));
    }

    [Fact]
    public void Ensure_SecondCall_ReturnsTheSameId()
    {
        using var home = new DaemonTestHome();

        Assert.Equal(DaemonId.Ensure(home.Paths), DaemonId.Ensure(home.Paths));
    }

    [Fact]
    public async Task Ensure_EightParallelCalls_ReturnOneValueAndLeaveOnlyTheIdFile()
    {
        using var home = new DaemonTestHome();
        using var start = new ManualResetEventSlim();
        var calls = Enumerable
            .Range(0, 8)
            .Select(_ => Task.Run(() =>
            {
                start.Wait();
                return DaemonId.Ensure(home.Paths);
            }))
            .ToArray();

        start.Set();
        var values = await Task.WhenAll(calls);

        Assert.Single(values.Distinct());
        Assert.Equal(values[0], System.IO.File.ReadAllText(DaemonId.PathFor(home.Paths)));
        Assert.Equal([DaemonId.PathFor(home.Paths)], Directory.GetFileSystemEntries(home.Paths.DaemonDir));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Ensure_NoFile_WritesFileMode0600()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new DaemonTestHome();

        DaemonId.Ensure(home.Paths);

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, System.IO.File.GetUnixFileMode(DaemonId.PathFor(home.Paths)));
    }

    [Fact]
    public void Ensure_EmptyFileBlocksTheLink_Throws()
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        System.IO.File.WriteAllText(DaemonId.PathFor(home.Paths), "");

        Assert.ThrowsAny<Exception>(() => DaemonId.Ensure(home.Paths));
        Assert.Equal([DaemonId.PathFor(home.Paths)], Directory.GetFileSystemEntries(home.Paths.DaemonDir));
    }

    [Fact]
    public void Ensure_FileOfOnlyWhiteSpace_BlocksTheLinkAndThrowsLikeAnEmptyFile()
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        System.IO.File.WriteAllText(DaemonId.PathFor(home.Paths), " \n ");

        Assert.ThrowsAny<Exception>(() => DaemonId.Ensure(home.Paths));
        Assert.Empty(Directory.GetFiles(home.Paths.DaemonDir, "*.tmp"));
    }

    [Fact]
    public void Ensure_DaemonDirectoryIsAFile_ThrowsAndLeavesNoTempFile()
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(Path.GetDirectoryName(home.Paths.DaemonDir)!);
        System.IO.File.WriteAllText(home.Paths.DaemonDir, "blocker");

        Assert.ThrowsAny<IOException>(() => DaemonId.Ensure(home.Paths));
        Assert.Equal("blocker", System.IO.File.ReadAllText(home.Paths.DaemonDir));
    }

    [Fact]
    public void Ensure_MintedId_IsTheSameValueTheFileHoldsWithoutANewline()
    {
        using var home = new DaemonTestHome();

        var id = DaemonId.Ensure(home.Paths);

        Assert.Equal(id, System.IO.File.ReadAllText(DaemonId.PathFor(home.Paths)));
    }
}
