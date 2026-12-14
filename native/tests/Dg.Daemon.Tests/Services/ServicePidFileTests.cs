using Dg.Daemon.Services;

namespace Dg.Daemon.Tests.Services;

public sealed class ServicePidFileTests : IDisposable
{
    private readonly string _daemonDir = Directory.CreateTempSubdirectory("dg-pidfile-").FullName;

    public void Dispose() => Directory.Delete(_daemonDir, recursive: true);

    private string Seed(string label, string text)
    {
        var path = ServicePidFile.PathOf(_daemonDir, label);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, text);
        return path;
    }

    private static int DeadPid()
    {
        using var process = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(OperatingSystem.IsWindows() ? "cmd" : "/bin/sh", OperatingSystem.IsWindows() ? "/c exit 0" : "-c \"exit 0\"") { UseShellExecute = false })!;
        process.WaitForExit();
        return process.Id;
    }

    [Fact]
    public void PathOf_PutsTheFileInTheServicesFolderOfTheDaemonDirectory()
    {
        Assert.Equal(Path.Combine(_daemonDir, "services", "svc.pid"), ServicePidFile.PathOf(_daemonDir, "svc"));
    }

    [Fact]
    public void Stale_NoFile_GivesNoConflict()
    {
        Assert.Null(ServicePidFile.Stale(_daemonDir, "svc"));
    }

    [Fact]
    public void Stale_PidOfAProcessThatIsGone_GivesNoConflictAndRemovesTheFile()
    {
        var path = Seed("svc", DeadPid().ToString(System.Globalization.CultureInfo.InvariantCulture));

        Assert.Null(ServicePidFile.Stale(_daemonDir, "svc"));
        Assert.False(File.Exists(path));
    }

    [Theory]
    [InlineData("not-a-number")]
    [InlineData("")]
    [InlineData("-5")]
    [InlineData("0")]
    public void Stale_UnusablePidText_GivesNoConflictAndRemovesTheFile(string text)
    {
        var path = Seed("svc", text);

        Assert.Null(ServicePidFile.Stale(_daemonDir, "svc"));
        Assert.False(File.Exists(path));
    }

    [Fact]
    public void Stale_PidOfALiveProcess_GivesTheBunConflictTextAndKeepsTheFile()
    {
        var pid = Environment.ProcessId;
        var path = Seed("svc", pid.ToString(System.Globalization.CultureInfo.InvariantCulture));

        var conflict = ServicePidFile.Stale(_daemonDir, "svc");

        Assert.Equal($"an earlier instance (pid {pid}) is still running; stop it, or delete {path} if that pid is not the service", conflict);
        Assert.True(File.Exists(path));
    }
}
