using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class PluginManifestsTests : IDisposable
{
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-manifest-").FullName;

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private static string Base(string extra, string kind = "job", string entry = "entry = { command = \"run\", args = [\"--x\"] }") =>
        $"name = \"demo\"\nversion = \"1.0.0\"\nkind = \"{kind}\"\n{entry}\n{extra}";

    public static TheoryData<string> Rows => JobFixtures.Names("manifest", "parse");

    [Theory]
    [MemberData(nameof(Rows))]
    public void ParseFolderManifest_FixtureRow_GivesTheBunDeclarationOrError(string rowName)
    {
        var row = JobFixtures.Row("manifest", rowName);

        if (row.At("expect").Has("error"))
        {
            var failure = Assert.Throws<DaemonCliException>(() => PluginManifests.ParseFolderManifest(row.Text("text"), "/x/plugin.toml"));
            Assert.Equal(row.At("expect").Text("error"), failure.Message);
            return;
        }
        Assert.Equal(JobFixtures.Compact(row.At("expect").At("dg")), JobFixtures.Compact(PluginManifests.ParseFolderManifest(row.Text("text"), "/x/plugin.toml").Dg));
    }

    [Fact]
    public void ParseFolderManifest_JobKind_BuildsTheDgBlockFromTheEntry()
    {
        var folder = PluginManifests.ParseFolderManifest(Base(""), "/x/plugin.toml");

        Assert.Equal("""{"jobs":{"demo":{"argv":["run","--x"],"continuous":true}}}""", JobFixtures.Compact(folder.Dg));
    }

    [Fact]
    public void ParseFolderManifest_CredentialsList_IsCopiedIntoTheEntry()
    {
        var folder = PluginManifests.ParseFolderManifest(Base("[permissions]\ncredentials = [\"a/b\", \"c\"]"), "/x/plugin.toml");

        Assert.Equal("""{"jobs":{"demo":{"argv":["run","--x"],"continuous":true,"credentials":["a/b","c"]}}}""", JobFixtures.Compact(folder.Dg));
    }

    [Fact]
    public void ParseFolderManifest_KindThatIsNotJob_Fails()
    {
        var failure = Assert.Throws<DaemonCliException>(() => PluginManifests.ParseFolderManifest(Base("", "skill", "entry = { command = \"run\" }\ncommit = \"" + new string('a', 40) + "\"\nsource = \"https://example.org/x.git\""), "/x/plugin.toml"));

        Assert.Equal("dg job: plugin.toml is a skill plugin, not a job. Next: set kind = \"job\" in plugin.toml.", failure.Message);
    }

    [Fact]
    public void ParseFolderManifest_BuiltInEntry_Fails()
    {
        var failure = Assert.Throws<DaemonCliException>(() => PluginManifests.ParseFolderManifest(Base("", "job", "entry = { builtin = \"x\" }"), "/x/plugin.toml"));

        Assert.Equal("dg job: plugin.toml has a built-in entry, which has no argv. Next: set entry.command and entry.args in plugin.toml.", failure.Message);
    }

    [Fact]
    public void ReadFolderManifest_FolderWithoutTheFile_IsNull()
    {
        Assert.Null(PluginManifests.ReadFolderManifest(_dir));
    }

    [Fact]
    public void ReadFolderManifest_FileOver64KiB_FailsBeforeParsing()
    {
        File.WriteAllText(Path.Combine(_dir, "plugin.toml"), new string('#', 65537));

        var failure = Assert.Throws<DaemonCliException>(() => PluginManifests.ReadFolderManifest(_dir));

        Assert.Equal($"dg job: {Path.Combine(_dir, "plugin.toml")} is larger than 64 KiB. Next: shrink plugin.toml.", failure.Message);
    }

    [Fact]
    public void ReadFolderManifest_FileOfExactly64KiB_IsParsedNotRefusedForSize()
    {
        File.WriteAllText(Path.Combine(_dir, "plugin.toml"), new string('#', 65536));

        var failure = Assert.Throws<DaemonCliException>(() => PluginManifests.ReadFolderManifest(_dir));

        Assert.DoesNotContain("larger than 64 KiB", failure.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ReadFolderManifest_DirectoryNamedPluginToml_IsRefusedAsNotRegular()
    {
        var folder = Directory.CreateDirectory(Path.Combine(_dir, "plugin.toml")).FullName;

        var failure = Assert.Throws<DaemonCliException>(() => PluginManifests.ReadFolderManifest(_dir));

        Assert.Equal($"dg job: {folder} is not a regular file. Next: replace it with a regular plugin.toml.", failure.Message);
    }

    [Fact]
    public async Task ReadFolderManifest_FifoNamedPluginToml_IsRefusedWithoutBlocking()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux() || OperatingSystem.IsMacOS(), "FIFOs need a POSIX host");
        var fifo = Path.Combine(_dir, "plugin.toml");
        using (var make = System.Diagnostics.Process.Start("mkfifo", fifo))
            await make!.WaitForExitAsync(TestContext.Current.CancellationToken);

        var read = Task.Run(() => Record.Exception(() => PluginManifests.ReadFolderManifest(_dir)), TestContext.Current.CancellationToken);
        var first = await Task.WhenAny(read, Task.Delay(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));

        Assert.True(first == read, "a FIFO plugin.toml blocked the read");
        var failure = Assert.IsType<DaemonCliException>(await read);
        Assert.Equal($"dg job: {fifo} is not a regular file. Next: replace it with a regular plugin.toml.", failure.Message);
    }

    [Fact]
    public void AssertManifestPin_CommitThatDiffers_GivesTheBunText()
    {
        var sha = new string('b', 40);
        var pin = new SourcePin("commit", new string('a', 40));

        var failure = Assert.Throws<DaemonCliException>(() => PluginManifests.AssertManifestPin(pin, sha));

        Assert.Equal(
            $"dg job: plugin.toml pins commit {new string('a', 40)}, which is not the checked-out commit {sha}. Next: remove the pin from plugin.toml, or set commit to {sha}.",
            failure.Message
        );
    }

    [Fact]
    public void AssertManifestPin_MatchingCommitOrNoPin_Passes()
    {
        var sha = new string('b', 40);

        PluginManifests.AssertManifestPin(new SourcePin("commit", sha), sha);
        PluginManifests.AssertManifestPin(null, sha);
    }

    [Fact]
    public void AssertManifestPin_Sha256Pin_IsRefusedAsNotACommit()
    {
        var failure = Assert.Throws<DaemonCliException>(() => PluginManifests.AssertManifestPin(new SourcePin("sha256", "ab"), new string('b', 40)));

        Assert.StartsWith("dg job: plugin.toml pins sha256 ab, which is not the checked-out commit", failure.Message);
    }
}
