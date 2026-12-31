using Dg.Core.Config;
using Dg.Core.Paths;

namespace Dg.Core.Tests.Config;

public sealed class ConfigEditorTests : IDisposable
{
    private const string Phi = "https://chart.phi.test";
    private readonly string _home = Directory.CreateTempSubdirectory("dg-core-editor-").FullName;
    private readonly ConfigLocation _location;

    public ConfigEditorTests()
    {
        var env = new Dictionary<string, string?> { ["DG_HOME"] = _home, ["HOME"] = _home };
        var seams = DgPathSeams.Current(env);
        _location = new ConfigLocation(DgPaths.Resolve(seams).GetOrThrow(), _home, seams);
    }

    public void Dispose() => Directory.Delete(_home, recursive: true);

    private void Write(string text)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(_location.File)!);
        File.WriteAllText(_location.File, text);
    }

    private IReadOnlyList<string> Sites() => DgConfig.Parse(File.ReadAllText(_location.File), _location.File).Value!.PwPhiSites;

    [Fact]
    public void AddPhiSite_WithNoFile_WritesTheListWithOneSite()
    {
        Assert.Null(ConfigEditor.AddPhiSite(_location, Phi));

        Assert.Equal("[pw]\nphi_sites = [ \"https://chart.phi.test\" ]\n", File.ReadAllText(_location.File));
    }

    [Fact]
    public void AddPhiSite_KeepsTheOtherSitesAndKeys()
    {
        Write("[install]\ncli_only = true\n[pw]\nmode = \"ext\"\nphi_sites = [\"https://a.test\"]\n");

        Assert.Null(ConfigEditor.AddPhiSite(_location, Phi));

        Assert.Equal(["https://a.test", Phi], Sites());
        Assert.Contains("cli_only = true", File.ReadAllText(_location.File), StringComparison.Ordinal);
        Assert.Contains("mode = \"ext\"", File.ReadAllText(_location.File), StringComparison.Ordinal);
    }

    [Fact]
    public void AddPhiSite_ThatIsListed_ChangesNoByte()
    {
        var text = $"# kept\n[pw]\nphi_sites = [\"{Phi}\"]\n";
        Write(text);

        Assert.Null(ConfigEditor.AddPhiSite(_location, Phi));

        Assert.Equal(text, File.ReadAllText(_location.File));
    }

    [Fact]
    public void AddPhiSite_ToAFileThatDoesNotParse_GivesTheErrorAndKeepsTheBytes()
    {
        Write("[pw\nphi_sites = ");

        var error = ConfigEditor.AddPhiSite(_location, Phi);

        Assert.StartsWith($"dg config: {_location.File}:", error, StringComparison.Ordinal);
        Assert.Equal("[pw\nphi_sites = ", File.ReadAllText(_location.File));
    }

    [Fact]
    public void AddPhiSite_WhileOlderConfigFilesWaitToMove_WritesNoFile()
    {
        var old = _location.Paths.ConfigPath;
        Directory.CreateDirectory(Path.GetDirectoryName(old)!);
        File.WriteAllText(old, "{}");

        var error = ConfigEditor.AddPhiSite(_location, Phi);

        Assert.Contains("older config files still wait to move", error, StringComparison.Ordinal);
        Assert.False(File.Exists(_location.File));
    }

    [Fact]
    public async Task AddPhiSite_ManyAtOnce_LosesNone()
    {
        var sites = Enumerable.Range(0, 3).Select(index => $"https://site{index}.phi.test").ToArray();

        var errors = await Task.WhenAll(sites.Select(site => Task.Run(() => ConfigEditor.AddPhiSite(_location, site))));

        Assert.All(errors, Assert.Null);
        Assert.Equal(sites, Sites().Order(StringComparer.Ordinal));
    }
}
