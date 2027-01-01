using Dg.Daemon.Commands;
using Dg.Daemon.Tests.Commands;

namespace Dg.Daemon.Tests.Settings;

public sealed class SettingsVerbTests
{
    private static StubDaemon Daemon(StubReply reply) =>
        StubDaemon.Healthy(LifecycleRig.Instance, request => request.Path == "/settings/code" ? reply : null);

    [Fact]
    public async Task Settings_LiveNativeDaemon_PrintsTheAddressWithTheCode()
    {
        using var rig = new LifecycleRig();
        using var daemon = Daemon(new StubReply(200, """{"code":"fixture-code_1"}"""));
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port));
        var owner = Dg.Core.Daemon.OwnerToken.Ensure(rig.Paths);

        var exit = await rig.RunAsync("settings");

        Assert.Equal(0, exit);
        Assert.Equal($"http://127.0.0.1:{daemon.Port}/settings#code=fixture-code_1\n", rig.Stdout);
        var post = Assert.Single(daemon.Requests, request => request.Path == "/settings/code");
        Assert.Equal("POST", post.Method);
        Assert.Equal(owner, post.Headers["x-dg-owner-token"]);
        Assert.False(post.Headers.ContainsKey("origin"));
    }

    [Fact]
    public async Task Settings_NoDaemon_ExitsOne()
    {
        using var rig = new LifecycleRig();

        var exit = await rig.RunAsync("settings");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: no daemon is running\n", rig.Stderr);
        Assert.Equal("", rig.Stdout);
    }

    [Fact]
    public async Task Settings_AnotherProgramOnTheRecordedPort_NeverGetsTheOwnerToken()
    {
        using var rig = new LifecycleRig();
        using var other = StubDaemon.Healthy("another-instance", _ => new StubReply(200, """{"code":"x"}"""));
        rig.WritePidFile(LifecycleRig.HandleOn(other.Port));
        Dg.Core.Daemon.OwnerToken.Ensure(rig.Paths);

        var exit = await rig.RunAsync("settings");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: no daemon is running\n", rig.Stderr);
        Assert.All(other.Requests, request => Assert.DoesNotContain("x-dg-owner-token", request.Headers.Keys));
    }

    [Fact]
    public async Task Settings_DaemonStopsAnswering_ExitsOneAfterTheLimit()
    {
        using var rig = new LifecycleRig { Timeouts = LifecycleTimeouts.Default with { SettingsTimeout = TimeSpan.FromMilliseconds(50) } };
        using var gate = new ManualResetEventSlim();
        using var daemon = StubDaemon.Healthy(
            LifecycleRig.Instance,
            request =>
            {
                if (request.Path == "/settings/code")
                    gate.Wait(TimeSpan.FromSeconds(10));
                return new StubReply(200, """{"code":"late"}""");
            }
        );
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port));

        var exit = await rig.RunAsync("settings");
        gate.Set();

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: the daemon did not answer in time. Next: run the command again.\n", rig.Stderr);
        Assert.Equal("", rig.Stdout);
    }

    [Theory]
    [InlineData(404, "not found", "dg daemon: settings need the native daemon.\n")]
    [InlineData(429, "slow", "dg daemon: could not open settings: 429 slow\n")]
    [InlineData(200, "{}", "dg daemon: the daemon answered /settings/code with no code\n")]
    public async Task Settings_DaemonWithoutACode_ExitsOneAndPrintsNoAddress(int status, string body, string expected)
    {
        using var rig = new LifecycleRig();
        using var daemon = Daemon(new StubReply(status, body));
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port));

        var exit = await rig.RunAsync("settings");

        Assert.Equal(1, exit);
        Assert.Equal(expected, rig.Stderr);
        Assert.Equal("", rig.Stdout);
    }
}
