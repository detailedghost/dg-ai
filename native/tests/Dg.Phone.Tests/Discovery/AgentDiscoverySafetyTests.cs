using System.Diagnostics;
using Dg.Phone.Discovery;
using Dg.Phone.Store;

namespace Dg.Phone.Tests.Discovery;

public sealed class AgentDiscoverySafetyTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-names-safe-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private AgentDiscovery Discovery() =>
        new(
            new AgentDiscoveryOptions
            {
                Env = new Dictionary<string, string?>(),
                Home = Path.Join(_root, "home"),
                SessionsDir = Path.Join(_root, "sessions"),
                DaemonDb = Path.Join(_root, "daemon.db"),
                Cwd = _root,
                Time = TimeProvider.System,
            }
        );

    private static void MakeFifo(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        using var made = Process.Start(new ProcessStartInfo("mkfifo", path) { UseShellExecute = false })!;
        made.WaitForExit();
        Assert.Equal(0, made.ExitCode);
    }

    [Theory]
    [InlineData("home/.claude/sessions/pipe.json")]
    [InlineData("home/.grok/agents/pipe.json")]
    [InlineData("home/.codex/session_index.jsonl")]
    [InlineData("sessions/pipe.json")]
    public async Task Discover_APipeWhereAFileShouldBe_ReturnsWithoutReadingIt(string relative)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "mkfifo is POSIX");
        MakeFifo(Path.Join(_root, relative));

        var found = await Task.Run(() => Discovery().Discover(), TestContext.Current.CancellationToken)
            .WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Empty(found);
    }

    [Fact]
    public async Task Discover_ASymlinkToAFile_IsNotFollowed()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symlinks need privileges");
        var sessions = Path.Join(_root, "home", ".claude", "sessions");
        Directory.CreateDirectory(sessions);
        var target = Path.Join(_root, "outside.json");
        await File.WriteAllTextAsync(target, """{"id":"x","name":"outside"}""", TestContext.Current.CancellationToken);
        File.CreateSymbolicLink(Path.Join(sessions, "link.json"), target);

        Assert.Empty(Discovery().Discover());
    }

    [Fact]
    public void Discover_FileChangesBetweenScans_ReturnsTheNewNameAndDropsDeletedFiles()
    {
        var sessions = Path.Join(_root, "home", ".claude", "sessions");
        Directory.CreateDirectory(sessions);
        var file = Path.Join(sessions, "a.json");
        File.WriteAllText(file, """{"id":"a","name":"first-name"}""");
        var discovery = Discovery();

        Assert.Equal(["first-name"], discovery.Discover().Select(static a => a.Handle));
        Assert.Equal(["first-name"], discovery.Discover().Select(static a => a.Handle));
        File.WriteAllText(file, """{"id":"a","name":"second-name-longer"}""");
        File.SetLastWriteTimeUtc(file, DateTime.UtcNow.AddMinutes(-3));
        Assert.Equal(["second-name-longer"], discovery.Discover().Select(static a => a.Handle));
        File.Delete(file);
        Assert.Empty(discovery.Discover());
    }

    [Fact]
    public void Discover_DgSessionFileOverTheCap_IsSkipped()
    {
        var sessions = Path.Join(_root, "sessions");
        Directory.CreateDirectory(sessions);
        File.WriteAllText(
            Path.Join(sessions, "big.json"),
            """{"sessionId":"big","token":"t","cwd":"/x","agentIdentity":"huge-one"}""".PadRight(1_048_577)
        );

        Assert.Empty(Discovery().Discover());
    }

    [Fact]
    public void Discover_SameSizeRewriteRightAfterTheFirstScan_IsSeen()
    {
        var sessions = Path.Join(_root, "home", ".claude", "sessions");
        Directory.CreateDirectory(sessions);
        var file = Path.Join(sessions, "a.json");
        File.WriteAllText(file, """{"id":"a","name":"name-one"}""");
        var stamp = File.GetLastWriteTimeUtc(file);
        var discovery = Discovery();

        Assert.Equal(["name-one"], discovery.Discover().Select(static a => a.Handle));
        File.WriteAllText(file, """{"id":"a","name":"name-two"}""");
        File.SetLastWriteTimeUtc(file, stamp);

        Assert.Equal(["name-two"], discovery.Discover().Select(static a => a.Handle));
    }

    [Fact]
    public void OpenRead_SymlinkOrPipe_NeverFollowsOrBlocks()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX only");
        var target = Path.Join(_root, "real.json");
        File.WriteAllText(target, "{}");
        var link = Path.Join(_root, "link.json");
        File.CreateSymbolicLink(link, target);
        var pipe = Path.Join(_root, "pipe.json");
        MakeFifo(pipe);

        Assert.Null(RegularFiles.OpenRead(link));
        using var opened = RegularFiles.OpenRead(pipe);
        using var regular = RegularFiles.OpenRead(target);
        Assert.NotNull(regular);
        Assert.Equal(2, RandomAccess.GetLength(regular));
    }

    [Fact]
    public void JsRecord_DefaultValue_IsHarmless()
    {
        var empty = default(JsRecord);

        Assert.Null(empty.Trimmed("name"));
        empty.Dispose();
    }
}
