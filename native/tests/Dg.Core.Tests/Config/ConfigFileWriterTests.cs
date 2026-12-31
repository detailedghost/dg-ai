using Dg.Core.Config;
using Dg.Core.Files;

namespace Dg.Core.Tests.Config;

public sealed class ConfigFileWriterTests : IDisposable
{
    private readonly string _home = Directory.CreateTempSubdirectory("dg-core-writer-").FullName;

    public void Dispose() => Directory.Delete(_home, recursive: true);

    [Theory]
    [InlineData("[pw\nphi_sites = [\"https://a.test\"]\n")]
    [InlineData("[pw]\nphi_sites = [\"https://a.test/chart\"]\n")]
    [InlineData("[pw]\nphi_sites = [\"https://a.test\"]\n")]
    public void Write_WhenTheOldListIsUnknownOrDropped_RefusesAndKeepsTheFile(string before)
    {
        var file = Path.Combine(_home, "config.toml");
        File.WriteAllText(file, before);

        Assert.Throws<ConfigRefusedException>(() => ConfigFileWriter.TryReplace(file, before, "[install]\ncli_only = true\n"));

        Assert.Equal(before, File.ReadAllText(file));
    }

    [Fact]
    public async Task Write_WhenAnotherProcessAddsASiteMeanwhile_WritesNothing()
    {
        var file = Path.Combine(_home, "config.toml");
        const string added = "[pw]\nphi_sites = [\"https://a.test\", \"https://new.test\"]\n";
        const string before = "[pw]\nphi_sites = [\"https://a.test\"]\n";
        await File.WriteAllTextAsync(file, before, TestContext.Current.CancellationToken);
        var held = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var other = Task.Run(
            () => InstallLock.With(
                _home,
                () =>
                {
                    held.SetResult();
                    Thread.Sleep(300);
                    File.WriteAllText(file, added);
                    return 0;
                },
                new InstallLockOptions { FileName = ".config.lock" }
            ),
            TestContext.Current.CancellationToken
        );
        await held.Task;

        var replaced = ConfigFileWriter.TryReplace(file, before, "[install]\ncli_only = true\n[pw]\nphi_sites = [\"https://a.test\"]\n");
        await other;

        Assert.False(replaced);
        Assert.Equal(added, await File.ReadAllTextAsync(file, TestContext.Current.CancellationToken));
        Assert.Equal([file], Directory.GetFileSystemEntries(_home));
    }

    [Fact]
    public void Write_ThroughALink_WaitsForTheLockBesideTheRealFile()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symbolic links need a privilege on Windows");
        const string before = "[pw]\nphi_sites = [\"https://a.test\"]\n";
        var real = Directory.CreateDirectory(Path.Combine(_home, "real")).FullName;
        var linked = Directory.CreateDirectory(Path.Combine(_home, "linked")).FullName;
        var file = Path.Combine(real, "config.toml");
        var link = Path.Combine(linked, "config.toml");
        File.WriteAllText(file, before);
        File.CreateSymbolicLink(link, file);
        File.WriteAllText(Path.Combine(real, ".config.lock"), $"{Environment.ProcessId}:");

        var refused = Assert.Throws<ConfigRefusedException>(() => ConfigFileWriter.TryReplace(link, before, before + "[install]\ncli_only = true\n"));

        Assert.Contains(Path.Combine(real, ".config.lock"), refused.Message, StringComparison.Ordinal);
        Assert.Equal(before, File.ReadAllText(file));
        Assert.Equal([link], Directory.GetFileSystemEntries(linked));
    }

    [Theory]
    [InlineData("gone.toml")]
    [InlineData("config.toml")]
    [InlineData("plain/config.toml")]
    public void Write_ThroughALinkThatLeadsToNoFile_FailsAndKeepsTheLink(string leadsTo)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symbolic links need a privilege on Windows");
        File.WriteAllText(Path.Combine(_home, "plain"), "");
        var link = Path.Combine(_home, "config.toml");
        File.CreateSymbolicLink(link, Path.Combine(_home, leadsTo));

        Assert.ThrowsAny<Exception>(() => ConfigFileWriter.TryReplace(link, "", "[install]\ncli_only = true\n"));

        Assert.Equal(Path.Combine(_home, leadsTo), new FileInfo(link).LinkTarget);
    }

    [Fact]
    public void Write_WhenTheRealFileCannotBeReached_FailsAndKeepsTheLink()
    {
        if (OperatingSystem.IsWindows())
            return;
        Assert.SkipWhen(Environment.IsPrivilegedProcess, "root reads through a closed folder");
        var closed = Directory.CreateDirectory(Path.Combine(_home, "closed")).FullName;
        var real = Path.Combine(closed, "config.toml");
        var link = Path.Combine(_home, "config.toml");
        File.WriteAllText(real, "[pw]\nphi_sites = [\"https://a.test\"]\n");
        File.CreateSymbolicLink(link, real);
        File.SetUnixFileMode(closed, UnixFileMode.None);
        try
        {
            Assert.ThrowsAny<Exception>(() => ConfigFileWriter.TryReplace(link, "", "[install]\ncli_only = true\n"));
        }
        finally
        {
            File.SetUnixFileMode(closed, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        Assert.Equal(real, new FileInfo(link).LinkTarget);
    }

    [Fact]
    public void Write_WhenNoFileExists_WritesIt()
    {
        var file = Path.Combine(_home, "config.toml");

        Assert.True(ConfigFileWriter.TryReplace(file, "", "[install]\ncli_only = true\n"));

        Assert.Equal("[install]\ncli_only = true\n", File.ReadAllText(file));
    }
}
