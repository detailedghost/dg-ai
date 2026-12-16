using Dg.Core.Paths;
using Dg.Daemon.Gate;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Gate;

public sealed class PrestartStampTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-stamp-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private string Write(string body)
    {
        var path = Path.Combine(_dir, "native-prestart.json");
        File.WriteAllText(path, body);
        return path;
    }

    [Fact]
    public void Read_CompleteStamp_GivesVersionAndSchema()
    {
        var stamp = PrestartStamp.Read(Write("""{"version":"9.13.0","schema":16}"""));

        Assert.Equal(new PrestartStamp("9.13.0", 16), stamp);
    }

    [Fact]
    public void Read_ExtraMembersAndWhitespace_AreAccepted()
    {
        var stamp = PrestartStamp.Read(Write(" {\"schema\": 16, \"note\": [1,2], \"version\": \"1.2.3\"}\n"));

        Assert.Equal(new PrestartStamp("1.2.3", 16), stamp);
    }

    [Fact]
    public void Read_MissingFile_IsNull()
    {
        Assert.Null(PrestartStamp.Read(Path.Combine(_dir, "absent.json")));
    }

    [Theory]
    [InlineData("")]
    [InlineData("{")]
    [InlineData("{\"version\":\"9.13.0\",\"sche")]
    [InlineData("[]")]
    [InlineData("null")]
    [InlineData("""{"version":"9.13.0"}""")]
    [InlineData("""{"schema":16}""")]
    [InlineData("""{"version":9,"schema":16}""")]
    [InlineData("""{"version":"9.13.0","schema":"16"}""")]
    [InlineData("""{"version":"9.13.0","schema":16.5}""")]
    public void Read_Unreadable_IsNull(string body)
    {
        Assert.Null(PrestartStamp.Read(Write(body)));
    }

    [Fact]
    public void Current_IsTheBuildVersionAndTheNativeSchema()
    {
        Assert.Equal(new PrestartStamp(DaemonBuild.PackageVersion, DaemonDb.SchemaVersion), PrestartStamp.Current);
    }

    [Fact]
    public void PathFor_IsNativePrestartJsonInTheDaemonDirectory()
    {
        var env = new Dictionary<string, string?> { ["DG_HOME"] = _dir };
        var paths = DgPaths.Resolve(DgPathSeams.Current(env)).GetOrThrow();

        Assert.Equal(Path.Combine(paths.DaemonDir, "native-prestart.json"), PrestartStamp.PathFor(paths));
    }

    [Fact]
    public void Read_StampThatIsADirectory_IsNull()
    {
        var path = Path.Combine(_dir, "native-prestart.json");
        Directory.CreateDirectory(path);

        Assert.Null(PrestartStamp.Read(path));
    }

    [Fact]
    public void Read_StampWrittenByThePrivateAtomicWriter_RoundTripsAtMode0600()
    {
        var path = Path.Combine(_dir, "native-prestart.json");
        Dg.Core.Files.PrivateFile.WriteAtomic(path, System.Text.Encoding.UTF8.GetBytes("""{"version":"2.0.0","schema":16}"""));

        Assert.Equal(new PrestartStamp("2.0.0", 16), PrestartStamp.Read(path));
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
        Assert.Equal([path], Directory.GetFileSystemEntries(_dir));
    }
}
