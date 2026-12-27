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
    public void Write_WhenNoFileExists_WritesIt()
    {
        var file = Path.Combine(_home, "config.toml");

        Assert.True(ConfigFileWriter.TryReplace(file, "", "[install]\ncli_only = true\n"));

        Assert.Equal("[install]\ncli_only = true\n", File.ReadAllText(file));
    }
}
