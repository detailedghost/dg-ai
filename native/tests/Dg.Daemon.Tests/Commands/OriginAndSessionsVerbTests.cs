using Dg.Daemon.Config;
using Dg.Daemon.Http;

namespace Dg.Daemon.Tests.Commands;

public sealed class OriginAndSessionsVerbTests
{
    private static void Pin(LifecycleRig rig, string origin)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(rig.Paths.DaemonConfigPath)!);
        File.WriteAllText(rig.Paths.DaemonConfigPath, $$"""{"pinnedOrigin":"{{origin}}","other":1}""");
    }

    [Fact]
    public async Task OriginShow_NoPin_PrintsNoOriginPinnedYet()
    {
        using var rig = new LifecycleRig();

        var exit = await rig.RunAsync("origin", "show");

        Assert.Equal(0, exit);
        Assert.Equal("no origin pinned yet\n", rig.Stdout);
    }

    [Fact]
    public async Task OriginShow_PinnedOrigin_PrintsIt()
    {
        using var rig = new LifecycleRig();
        Pin(rig, Origin.ChromeExtensionOrigin);

        var exit = await rig.RunAsync("origin", "show");

        Assert.Equal(0, exit);
        Assert.Equal($"{Origin.ChromeExtensionOrigin}\n", rig.Stdout);
    }

    [Fact]
    public async Task OriginClear_PinnedOrigin_ForgetsItKeepsOtherKeysAndPrintsTheClearedLine()
    {
        using var rig = new LifecycleRig();
        Pin(rig, Origin.ChromeExtensionOrigin);

        var exit = await rig.RunAsync("origin", "clear");

        Assert.Equal(0, exit);
        Assert.Equal("cleared the pinned extension origin\n", rig.Stdout);
        Assert.Null(OriginPin.Get(rig.Paths.DaemonConfigPath));
        Assert.Contains("\"other\"", File.ReadAllText(rig.Paths.DaemonConfigPath), StringComparison.Ordinal);
    }

    [Fact]
    public async Task OriginClear_NothingPinned_StillExitsZeroWithTheClearedLine()
    {
        using var rig = new LifecycleRig();

        var exit = await rig.RunAsync("origin", "clear");

        Assert.Equal(0, exit);
        Assert.Equal("cleared the pinned extension origin\n", rig.Stdout);
    }

    [Fact]
    public async Task SessionsClear_NoPidFile_ExitsOneWithNoDaemonIsRunningOnStderr()
    {
        using var rig = new LifecycleRig();

        var exit = await rig.RunAsync("sessions", "clear");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: no daemon is running\n", rig.Stderr);
        Assert.Equal("", rig.Stdout);
    }

    [Theory]
    [InlineData("[]", "cleared 0 disconnected sessions\n")]
    [InlineData("[\"a\"]", "cleared 1 disconnected session\n")]
    [InlineData("[\"a\",\"b\"]", "cleared 2 disconnected sessions\n")]
    [InlineData("\"nope\"", "cleared 0 disconnected sessions\n")]
    public async Task SessionsClear_DaemonAnswers_PostsWithTheOwnerTokenAndCountsTheClosedSessions(string closed, string expected)
    {
        using var rig = new LifecycleRig();
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance, request => request.Path == "/sessions/clear" ? new StubReply(200, $$"""{"closed":{{closed}}}""") : null);
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port));
        var owner = Dg.Core.Daemon.OwnerToken.Ensure(rig.Paths);

        var exit = await rig.RunAsync("sessions", "clear");

        Assert.Equal(0, exit);
        Assert.Equal(expected, rig.Stdout);
        var post = Assert.Single(daemon.Requests, request => request.Path == "/sessions/clear");
        Assert.Equal("POST", post.Method);
        Assert.Equal(owner, post.Headers["x-dg-owner-token"]);
        Assert.Equal($"127.0.0.1:{daemon.Port}", post.Headers["host"]);
    }

    [Fact]
    public async Task SessionsClear_PidFileWithNoLiveDaemon_StillTriesThePostAndReportsTheConnectionFailureAsAFailure()
    {
        using var rig = new LifecycleRig();
        rig.WritePidFile(LifecycleRig.HandleOn(StubDaemon.ClosedPort()));

        var exit = await rig.RunAsync("sessions", "clear");

        Assert.Equal(1, exit);
        Assert.Equal("", rig.Stdout);
        Assert.StartsWith("dg daemon: ", rig.Stderr, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SessionsClear_DaemonRefusesWith500_ExitsOneWithTheStatusAndTheRedactedBody()
    {
        using var rig = new LifecycleRig();
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance, request => request.Path == "/sessions/clear" ? new StubReply(500, "boom") : null);
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port));

        var exit = await rig.RunAsync("sessions", "clear");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: could not clear sessions: 500 boom\n", rig.Stderr);
        Assert.Equal("", rig.Stdout);
    }
}
