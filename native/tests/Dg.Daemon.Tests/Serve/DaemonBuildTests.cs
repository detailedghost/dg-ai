namespace Dg.Daemon.Tests.Serve;

public sealed class DaemonBuildTests
{
    [Fact]
    public void PackageVersion_EqualsTheDaemonPackageJsonVersion()
    {
        Assert.Equal(DaemonBuild.PackageVersion, RepoPaths.DaemonPackageVersion());
    }

    [Fact]
    public void PackageVersion_EqualsTheVersionTheBunStatusReports()
    {
        Assert.Equal(DaemonBuild.PackageVersion, RepoPaths.StatusPackageVersion());
    }
}
