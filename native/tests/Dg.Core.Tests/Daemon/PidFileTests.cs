using System.Text;
using System.Text.Json;
using Dg.Core.Daemon;

namespace Dg.Core.Tests.Daemon;

public sealed class PidFileTests
{
    private const string File = "handle/pid-file.json";

    public static TheoryData<string> RowNames() => DaemonFixtures.RowNames(File);

    public static TheoryData<string> WrittenRowNames() =>
        DaemonFixtures.RowNames(File, where: row => row.Flag("accepted") && row.Text("text") is not null);

    private static DaemonHandle HandleOf(JsonElement row)
    {
        var fields = row.GetProperty("handle");
        return new DaemonHandle(
            fields.GetProperty("pid").GetDouble(),
            fields.GetProperty("port").GetDouble(),
            fields.GetProperty("instanceId").GetString()!,
            new DaemonVersions(fields.GetProperty("package").GetString()!, fields.GetProperty("protocol").GetDouble())
        );
    }

    private static DaemonHandle Handle(double pid, string instanceId) =>
        new(pid, 4000, instanceId, new DaemonVersions("1.0.0", 1));

    private static string[] ReapFiles(DaemonTestHome home) =>
        Directory.GetFiles(home.Paths.DaemonDir, "*.reap");

    [Theory]
    [MemberData(nameof(WrittenRowNames))]
    public void Write_FixtureRow_BytesEqualJsonStringifyOfTheHandle(string name)
    {
        using var home = new DaemonTestHome();
        var row = DaemonFixtures.Row(File, name);

        PidFile.Write(home.Paths.PidPath, HandleOf(row));

        Assert.Equal(Encoding.UTF8.GetBytes(row.GetProperty("text").GetString()!), System.IO.File.ReadAllBytes(home.Paths.PidPath));
    }

    [Theory]
    [MemberData(nameof(WrittenRowNames))]
    public void Serialize_FixtureRow_BytesEqualJsonStringifyOfTheHandle(string name)
    {
        var row = DaemonFixtures.Row(File, name);

        var bytes = PidFile.Serialize(HandleOf(row));

        Assert.Equal(Encoding.UTF8.GetBytes(row.GetProperty("text").GetString()!), bytes);
    }

    [Theory]
    [MemberData(nameof(RowNames))]
    public void Read_FixtureRow_GivesTheBunVerdict(string name)
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        var row = DaemonFixtures.Row(File, name);
        System.IO.File.WriteAllBytes(home.Paths.PidPath, Encoding.UTF8.GetBytes(row.GetProperty("input").GetString()!));

        var handle = PidFile.Read(home.Paths.PidPath);

        Assert.Equal(row.GetProperty("accepted").GetBoolean(), handle is not null);
    }

    [Fact]
    public void Read_MissingFile_GivesNull()
    {
        using var home = new DaemonTestHome();

        Assert.Null(PidFile.Read(home.Paths.PidPath));
    }

    [Fact]
    public void Write_ThenRead_RoundTripsTheHandle()
    {
        using var home = new DaemonTestHome();
        var handle = Handle(4242, "instance-a");

        PidFile.Write(home.Paths.PidPath, handle);

        Assert.Equal(handle, PidFile.Read(home.Paths.PidPath));
    }

    [Fact]
    public void Write_MissingDirectory_CreatesItAndLeavesNoTempFile()
    {
        using var home = new DaemonTestHome();

        PidFile.Write(home.Paths.PidPath, Handle(1, "a"));

        Assert.Equal([home.Paths.PidPath], Directory.GetFileSystemEntries(home.Paths.DaemonDir));
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, System.IO.File.GetUnixFileMode(home.Paths.DaemonDir));
    }

    [Fact]
    public void RemoveOwnedBy_FileOfAnotherInstance_LeavesTheFile()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle(10, "instance-b"));
        var before = System.IO.File.ReadAllBytes(home.Paths.PidPath);

        PidFile.RemoveOwnedBy(home.Paths.PidPath, 10, "instance-a");

        Assert.Equal(before, System.IO.File.ReadAllBytes(home.Paths.PidPath));
        Assert.Empty(ReapFiles(home));
    }

    [Fact]
    public void RemoveOwnedBy_SameInstanceWithAnotherPid_LeavesTheFile()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle(11, "instance-a"));

        PidFile.RemoveOwnedBy(home.Paths.PidPath, 10, "instance-a");

        Assert.True(System.IO.File.Exists(home.Paths.PidPath));
    }

    [Fact]
    public void RemoveOwnedBy_OwnFile_RemovesItAndLeavesNoClaimFile()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle(10, "instance-a"));

        PidFile.RemoveOwnedBy(home.Paths.PidPath, 10, "instance-a");

        Assert.False(System.IO.File.Exists(home.Paths.PidPath));
        Assert.Empty(ReapFiles(home));
    }

    [Fact]
    public void RemoveOwnedBy_MissingFile_ReturnsWithoutError()
    {
        using var home = new DaemonTestHome();

        PidFile.RemoveOwnedBy(home.Paths.PidPath, 10, "instance-a");

        Assert.False(System.IO.File.Exists(home.Paths.PidPath));
    }

    [Fact]
    public void RemoveOwnedBy_ClaimFileIsNamedForPidAndEndsInReap()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle(10, "instance-a"));
        string? claimed = null;

        PidFile.RemoveOwnedBy(home.Paths.PidPath, 10, "instance-a", path => claimed = path);

        Assert.NotNull(claimed);
        Assert.StartsWith(home.Paths.PidPath + ".", claimed, StringComparison.Ordinal);
        Assert.EndsWith(".reap", claimed, StringComparison.Ordinal);
        Assert.False(System.IO.File.Exists(claimed));
    }

    [Fact]
    public void RemoveOwnedBy_SuccessorAppearsAfterTheRename_KeepsTheSuccessorFile()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle(10, "instance-a"));
        var successor = Handle(20, "instance-c");

        PidFile.RemoveOwnedBy(home.Paths.PidPath, 10, "instance-a", _ => PidFile.Write(home.Paths.PidPath, successor));

        Assert.Equal(successor, PidFile.Read(home.Paths.PidPath));
        Assert.Empty(ReapFiles(home));
    }

    [Fact]
    public void RemoveOwnedBy_ClaimedFileIsNotOurs_LinksItBackAndRemovesTheClaim()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle(10, "instance-a"));
        var other = Handle(30, "instance-b");

        PidFile.RemoveOwnedBy(
            home.Paths.PidPath,
            10,
            "instance-a",
            claimed => System.IO.File.WriteAllBytes(claimed, PidFile.Serialize(other))
        );

        Assert.Equal(other, PidFile.Read(home.Paths.PidPath));
        Assert.Empty(ReapFiles(home));
    }

    [Fact]
    public void RemoveOwnedBy_ClaimedFileIsNotOursAndASuccessorExists_KeepsTheSuccessor()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle(10, "instance-a"));
        var other = Handle(30, "instance-b");
        var successor = Handle(20, "instance-c");

        PidFile.RemoveOwnedBy(
            home.Paths.PidPath,
            10,
            "instance-a",
            claimed =>
            {
                System.IO.File.WriteAllBytes(claimed, PidFile.Serialize(other));
                PidFile.Write(home.Paths.PidPath, successor);
            }
        );

        Assert.Equal(successor, PidFile.Read(home.Paths.PidPath));
        Assert.Empty(ReapFiles(home));
    }

    [Theory]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("[1,2]")]
    [InlineData("{\"pid\":1")]
    public void Read_FileThatIsNotAHandle_GivesNull(string content)
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        System.IO.File.WriteAllText(home.Paths.PidPath, content);

        Assert.Null(PidFile.Read(home.Paths.PidPath));
    }

    [Fact]
    public void Write_ExistingFile_ReplacesItWithTheNewHandle()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle(1, "first"));

        PidFile.Write(home.Paths.PidPath, Handle(2, "second"));

        var read = PidFile.Read(home.Paths.PidPath);
        Assert.Equal(2, read!.Pid);
        Assert.Equal("second", read.InstanceId);
        Assert.Empty(Directory.GetFiles(home.Paths.DaemonDir, "*.tmp"));
    }

    [Fact]
    public void RemoveOwnedBy_FileThatIsNotAHandle_LeavesItInPlace()
    {
        using var home = new DaemonTestHome();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        System.IO.File.WriteAllText(home.Paths.PidPath, "not json");

        PidFile.RemoveOwnedBy(home.Paths.PidPath, 1, "a");

        Assert.Equal("not json", System.IO.File.ReadAllText(home.Paths.PidPath));
        Assert.Empty(ReapFiles(home));
    }
}
