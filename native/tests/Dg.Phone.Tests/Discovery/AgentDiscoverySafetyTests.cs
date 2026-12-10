using System.Diagnostics;
using Dg.Phone.Discovery;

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
}
