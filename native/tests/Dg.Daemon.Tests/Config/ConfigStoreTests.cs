using Dg.Core.Json;
using Dg.Daemon.Config;

namespace Dg.Daemon.Tests.Config;

public sealed class ConfigStoreTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-config-store-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private string Write(string body)
    {
        var path = Path.Combine(_dir, "config.json");
        File.WriteAllText(path, body);
        return path;
    }

    [Fact]
    public void ReadTolerant_ObjectFile_GivesTheParsedObject()
    {
        var config = ConfigStore.ReadTolerant(Write("""{"jobsVersion":2,"jobs":{"a":{}}}"""));

        Assert.Equal(JsKind.Object, config.Kind);
        Assert.True(config.TryGetProperty("jobsVersion", out var version));
        Assert.Equal(2, version!.AsNumber());
    }

    [Fact]
    public void ReadTolerant_MissingFile_IsAnObjectWithNoMembers()
    {
        var config = ConfigStore.ReadTolerant(Path.Combine(_dir, "absent.json"));

        Assert.Equal(JsKind.Object, config.Kind);
        Assert.Empty(config.Properties);
    }

    [Theory]
    [InlineData("{not json")]
    [InlineData("")]
    [InlineData("[]")]
    [InlineData("[{\"jobsVersion\":2}]")]
    [InlineData("null")]
    [InlineData("7")]
    [InlineData("\"text\"")]
    public void ReadTolerant_UnparseableOrNotAnObject_IsAnObjectWithNoMembers(string body)
    {
        var config = ConfigStore.ReadTolerant(Write(body));

        Assert.Equal(JsKind.Object, config.Kind);
        Assert.False(config.TryGetProperty("jobsVersion", out _));
    }

    [Fact]
    public void ReadTolerant_PathIsADirectory_IsAnObjectWithNoMembers()
    {
        var config = ConfigStore.ReadTolerant(_dir);

        Assert.Equal(JsKind.Object, config.Kind);
        Assert.Empty(config.Properties);
    }

    [Fact]
    public void ReadTolerant_ReadsNothingBack_FileBytesAndTimeAreUnchanged()
    {
        var path = Write("""{"jobsVersion":1}""");
        var written = File.GetLastWriteTimeUtc(path);

        ConfigStore.ReadTolerant(path);

        Assert.Equal("""{"jobsVersion":1}""", File.ReadAllText(path));
        Assert.Equal(written, File.GetLastWriteTimeUtc(path));
        Assert.Equal(["config.json"], Directory.GetFileSystemEntries(_dir).Select(Path.GetFileName));
    }

    [Fact]
    public void ReadTolerant_JobsVersionAsAString_KeepsItAStringAndNotANumber()
    {
        var config = ConfigStore.ReadTolerant(Write("""{"jobsVersion":"2"}"""));

        Assert.True(config.TryGetProperty("jobsVersion", out var version));
        Assert.Equal(JsKind.String, version!.Kind);
    }

    [Fact]
    public void ReadTolerant_JobsVersionOne_IsTheNumberOne()
    {
        var config = ConfigStore.ReadTolerant(Write("""{"jobsVersion":1}"""));

        Assert.True(config.TryGetProperty("jobsVersion", out var version));
        Assert.Equal(JsKind.Number, version!.Kind);
        Assert.Equal(1, version.AsNumber());
    }

    [Fact]
    public void ReadTolerant_ArrayRootHoldingAnObject_DoesNotExposeTheInnerMembers()
    {
        var config = ConfigStore.ReadTolerant(Write("""[{"jobsVersion":2}]"""));

        Assert.Empty(config.Properties);
    }

    [Fact]
    public void ReadTolerant_EmptyFile_LeavesTheEmptyFileInPlace()
    {
        var path = Write("");

        ConfigStore.ReadTolerant(path);

        Assert.Equal(0, new FileInfo(path).Length);
    }
}
