using Dg.Core.Config;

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

        Assert.Throws<ConfigRefusedException>(() => ConfigFileWriter.Write(file, "[install]\ncli_only = true\n"));

        Assert.Equal(before, File.ReadAllText(file));
    }

    [Fact]
    public void Write_WhenNoFileExists_WritesIt()
    {
        var file = Path.Combine(_home, "config.toml");

        ConfigFileWriter.Write(file, "[install]\ncli_only = true\n");

        Assert.Equal("[install]\ncli_only = true\n", File.ReadAllText(file));
    }
}
