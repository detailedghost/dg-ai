using System.Text.Json;
using Dg.Core.Paths;
using Dg.Daemon.Gate;

namespace Dg.Daemon.Tests.Gate;

public sealed class LegacyLayoutProbeTests : IDisposable
{
    private const string SampleRoot = "/fixture";

    private readonly string _root = Directory.CreateTempSubdirectory("dg-layout-probe-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    public sealed record FixtureEntry(string Name, string[] Sources, string Target);

    public sealed record FixtureCase(string Mode, Dictionary<string, string> Env, string LegacyHome, FixtureEntry[] Entries);

    public sealed record Fixture(string Root, FixtureCase[] Cases);

    private static Fixture Load() =>
        JsonSerializer.Deserialize(
            File.ReadAllText(RepoPaths.Combine("pkg", "common", "fixtures", "daemon", "layout", "entries.json")),
            LayoutFixtureContext.Default.Fixture
        )!;

    public static TheoryData<string> Modes() => ["dg-home-set", "dg-home-unset"];

    private string Real(string sample) => sample.Replace(SampleRoot, _root, StringComparison.Ordinal);

    private static string Native(string path) => path.Replace('/', Path.DirectorySeparatorChar);

    private (DgPaths Paths, FixtureCase Case) PathsFor(string mode)
    {
        var fixtureCase = Load().Cases.Single(entry => entry.Mode == mode);
        var env = fixtureCase.Env.ToDictionary(pair => pair.Key, pair => (string?)Real(pair.Value), StringComparer.Ordinal);
        var seams = new DgPathSeams(
            OperatingSystem.IsWindows() ? DgPlatform.Windows : DgPlatform.Linux,
            Real(fixtureCase.Env["HOME"]),
            _root,
            env
        );
        return (DgPaths.Resolve(seams).GetOrThrow(), fixtureCase);
    }

    [Fact]
    public void Fixture_UsesTheSampleRootTheTestsReplace()
    {
        Assert.Equal(SampleRoot, Load().Root);
    }

    [Theory]
    [MemberData(nameof(Modes))]
    public void Entries_ForTheSamplePaths_AreTheFixtureRows(string mode)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows() && mode == "dg-home-unset", "the fixture rows use XDG roots, which Windows does not resolve");
        var (paths, fixtureCase) = PathsFor(mode);

        var entries = LegacyLayoutProbe.Entries(paths);

        Assert.Equal(fixtureCase.Entries.Select(row => row.Name), entries.Select(entry => entry.Name));
        for (var index = 0; index < entries.Count; index++)
        {
            Assert.Equal(fixtureCase.Entries[index].Sources.Select(source => Native(Real(source))), entries[index].Sources.Select(Native));
            Assert.Equal(Native(Real(fixtureCase.Entries[index].Target)), Native(entries[index].Target));
        }
    }

    [Theory]
    [MemberData(nameof(Modes))]
    public void Exists_HomeWithNoLegacyPath_IsFalse(string mode)
    {
        var (paths, _) = PathsFor(mode);

        Assert.False(LegacyLayoutProbe.Exists(paths));
    }

    [Theory]
    [MemberData(nameof(Modes))]
    public void Exists_OneLegacySourcePathOfEachEntry_IsTrueForThatEntry(string mode)
    {
        var (paths, _) = PathsFor(mode);
        foreach (var entry in LegacyLayoutProbe.Entries(paths))
        {
            foreach (var source in entry.Sources)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(source)!);
                File.WriteAllText(source, "legacy");

                Assert.True(LegacyLayoutProbe.Exists(entry), $"{entry.Name} {source}");
                Assert.True(LegacyLayoutProbe.Exists(paths), $"{entry.Name} {source}");

                File.Delete(source);
                Assert.False(LegacyLayoutProbe.Exists(entry), $"{entry.Name} {source} gone");
            }
            PruneEmptyParents(entry);
        }
    }

    private void PruneEmptyParents(LegacyLayoutEntry entry)
    {
        foreach (var source in entry.Sources)
        {
            for (var dir = Path.GetDirectoryName(source); dir is not null && dir.StartsWith(_root, StringComparison.Ordinal) && dir != _root; dir = Path.GetDirectoryName(dir))
            {
                if (Directory.Exists(dir) && !Directory.EnumerateFileSystemEntries(dir).Any())
                    Directory.Delete(dir);
            }
        }
    }

    [Fact]
    public void Exists_SourcePathThatIsTheSamePathAsItsTarget_IsFalse()
    {
        var same = Path.Combine(_root, "same-place");
        File.WriteAllText(same, "present");

        Assert.False(LegacyLayoutProbe.Exists(new LegacyLayoutEntry("sample", [same], same)));
    }

    [Fact]
    public void Exists_DanglingSymlinkAtASourcePath_CountsAsPresent()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symlink creation needs a privilege");
        var link = Path.Combine(_root, "dangling");
        File.CreateSymbolicLink(link, Path.Combine(_root, "nowhere"));

        Assert.True(LegacyLayoutProbe.Exists(new LegacyLayoutEntry("sample", [link], Path.Combine(_root, "target"))));
    }

    [Fact]
    public void Exists_ReadsNoContentAndChangesNothing()
    {
        var (paths, _) = PathsFor("dg-home-set");
        var entry = LegacyLayoutProbe.Entries(paths).First(candidate => candidate.Name == "skills");
        var source = entry.Sources[0];
        Directory.CreateDirectory(source);
        File.WriteAllText(Path.Combine(source, "inside.txt"), "x");
        var before = Directory.EnumerateFileSystemEntries(_root, "*", SearchOption.AllDirectories).Order().ToArray();

        LegacyLayoutProbe.Exists(paths);

        Assert.Equal(before, Directory.EnumerateFileSystemEntries(_root, "*", SearchOption.AllDirectories).Order().ToArray());
    }

    [Theory]
    [InlineData("other/../same-place")]
    [InlineData("./same-place")]
    public void Exists_SourceThatNormalizesToItsTarget_IsFalse(string spelling)
    {
        var target = Path.Combine(_root, "same-place");
        Directory.CreateDirectory(target);
        File.WriteAllText(Path.Combine(target, "inside"), "present");

        var entry = new LegacyLayoutEntry("sample", [Path.Combine(_root, spelling)], target);

        Assert.False(LegacyLayoutProbe.Exists(entry));
    }

    [Fact]
    public void Exists_OneSourceIsTheTargetAndAnotherIsDistinctAndPresent_IsTrue()
    {
        var target = Path.Combine(_root, "target");
        var other = Path.Combine(_root, "other");
        File.WriteAllText(target, "present");
        File.WriteAllText(other, "present");

        Assert.True(LegacyLayoutProbe.Exists(new LegacyLayoutEntry("sample", [target, other], target)));
        File.Delete(other);
        Assert.False(LegacyLayoutProbe.Exists(new LegacyLayoutEntry("sample", [target, other], target)));
    }

    [Fact]
    public void Exists_EntryWithNoSources_IsFalse()
    {
        Assert.False(LegacyLayoutProbe.Exists(new LegacyLayoutEntry("sample", [], Path.Combine(_root, "target"))));
    }

    [Fact]
    public void Exists_ThrowsOnANullEntry()
    {
        Assert.Throws<ArgumentNullException>(() => LegacyLayoutProbe.Exists((LegacyLayoutEntry)null!));
    }
}
