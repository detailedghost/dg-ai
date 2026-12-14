using Dg.Daemon.Services;

namespace Dg.Daemon.Tests.Services;

public sealed class LogRotationTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-logrot-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private string Log(int bytes)
    {
        var path = Path.Combine(_dir, "service-svc.log");
        File.WriteAllBytes(path, new byte[bytes]);
        return path;
    }

    [Fact]
    public void RotateIfLarge_AboveTheLimit_CopiesToDotOneAndTruncates()
    {
        var path = Log(2_001);

        LogRotation.RotateIfLarge(path, 2_000);

        Assert.Equal(2_001, new FileInfo(path + ".1").Length);
        Assert.Equal(0, new FileInfo(path).Length);
    }

    [Fact]
    public void RotateIfLarge_AtTheLimit_LeavesTheLogAlone()
    {
        var path = Log(2_000);

        LogRotation.RotateIfLarge(path, 2_000);

        Assert.Equal(2_000, new FileInfo(path).Length);
        Assert.False(File.Exists(path + ".1"));
    }

    [Fact]
    public void RotateIfLarge_MissingLog_DoesNothing()
    {
        LogRotation.RotateIfLarge(Path.Combine(_dir, "absent.log"), 10);

        Assert.Empty(Directory.GetFiles(_dir));
    }

    [Fact]
    public void RotateIfLarge_SecondRotation_ReplacesTheEarlierDotOne()
    {
        var path = Log(300);
        LogRotation.RotateIfLarge(path, 100);
        File.WriteAllBytes(path, new byte[500]);

        LogRotation.RotateIfLarge(path, 100);

        Assert.Equal(500, new FileInfo(path + ".1").Length);
    }
}
