using System.Text;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class RegularFileReadTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-regular-read-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    [Fact]
    public void TryRead_Directory_IsNotRegular()
    {
        var folder = Directory.CreateDirectory(Path.Combine(_dir, "plugin.toml")).FullName;

        var outcome = RegularFileRead.TryRead(folder, 1024, out var bytes);

        Assert.Equal(FileReadOutcome.NotRegular, outcome);
        Assert.Empty(bytes);
    }

    [Fact]
    public void TryRead_MissingPath_IsMissing()
    {
        var outcome = RegularFileRead.TryRead(Path.Combine(_dir, "absent.toml"), 1024, out var bytes);

        Assert.Equal(FileReadOutcome.Missing, outcome);
        Assert.Empty(bytes);
    }

    [Fact]
    public void TryRead_FileOverTheLimit_IsTooLarge()
    {
        var file = Path.Combine(_dir, "big.toml");
        File.WriteAllBytes(file, new byte[17]);

        var outcome = RegularFileRead.TryRead(file, 16, out var bytes);

        Assert.Equal(FileReadOutcome.TooLarge, outcome);
        Assert.Empty(bytes);
    }

    [Fact]
    public void TryRead_FileAtTheLimit_GivesItsBytes()
    {
        var file = Path.Combine(_dir, "edge.toml");
        File.WriteAllText(file, "0123456789abcdef");

        var outcome = RegularFileRead.TryRead(file, 16, out var bytes);

        Assert.Equal(FileReadOutcome.Read, outcome);
        Assert.Equal("0123456789abcdef", Encoding.UTF8.GetString(bytes));
    }
}
