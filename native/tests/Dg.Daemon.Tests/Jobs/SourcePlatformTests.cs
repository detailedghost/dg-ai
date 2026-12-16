using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class SourcePlatformTests
{
    [Theory]
    [InlineData("./bin/run", "linux", true)]
    [InlineData("bin\\run", "linux", false)]
    [InlineData("bin\\run", "win32", true)]
    [InlineData("./bin/run", "win32", true)]
    [InlineData("tool", "win32", false)]
    [InlineData("tool", "darwin", false)]
    public void HasSeparator_Name_CountsABackslashOnlyOnWindows(string name, string platform, bool expected) =>
        Assert.Equal(expected, SourceBuilds.HasSeparator(name, platform));

    [Theory]
    [InlineData("win32", false)]
    public void IsExecutable_OnWindows_IsAlwaysFalse(string platform, bool expected) =>
        Assert.Equal(expected, SourceBuilds.IsExecutable("/bin/sh", platform));

    [Fact]
    public void IsExecutable_OnLinuxForAnExecutableFile_IsTrue()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs POSIX modes");

        Assert.True(SourceBuilds.IsExecutable("/bin/sh", "linux"));
    }
}
