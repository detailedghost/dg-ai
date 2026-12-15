namespace Dg.Daemon.Tests.Commands;

public sealed class StatusVerbTests
{
    private const string AwkwardBody =
        "{\"b\":1,\"a\":[],\"n\":1.50,\"s\":\"\\u00e9\u00e9\\n\\u0001\\u2028\",\"big\":1e21,\"neg\":-0.0,\"nested\":{\"x\":[],\"y\":{}},\"arr\":[1,[2,[]],{}]}";

    private const string AwkwardPrinted =
        "{\n  \"b\": 1,\n  \"a\": [],\n  \"n\": 1.5,\n  \"s\": \"\u00e9\u00e9\\n\\u0001\u2028\",\n  \"big\": 1e+21,\n  \"neg\": 0,\n  \"nested\": {\n    \"x\": [],\n    \"y\": {}\n  },\n  \"arr\": [\n    1,\n    [\n      2,\n      []\n    ],\n    {}\n  ]\n}\n";

    [Fact]
    public async Task Status_NoPidFile_PrintsNoLiveDaemonAndExitsZero()
    {
        using var rig = new LifecycleRig();

        var exit = await rig.RunAsync("status");

        Assert.Equal(0, exit);
        Assert.Equal("dg daemon: no live daemon\n", rig.Stdout);
        Assert.Equal("", rig.Stderr);
    }

    [Fact]
    public async Task Status_LiveDaemon_PrintsTheStatusBodyWithTwoSpaceIndentAndAsksStatusWithTheLoopbackHost()
    {
        using var rig = new LifecycleRig();
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance, request => request.Path == "/status" ? new StubReply(200, """{"daemon":"dg-daemon","boundPort":4711,"list":[],"nested":{"a":1}}""") : null);
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port));

        var exit = await rig.RunAsync("status");

        Assert.Equal(0, exit);
        Assert.Equal("{\n  \"daemon\": \"dg-daemon\",\n  \"boundPort\": 4711,\n  \"list\": [],\n  \"nested\": {\n    \"a\": 1\n  }\n}\n", rig.Stdout);
        var status = Assert.Single(daemon.Requests, request => request.Path == "/status");
        Assert.Equal("GET", status.Method);
        Assert.Equal($"127.0.0.1:{daemon.Port}", status.Headers["host"]);
    }

    [Fact]
    public async Task Status_BodyWithNestedEmptyContainersNonAsciiTextAndAwkwardNumbers_PrintsWhatJsonStringifyWithTwoSpacesPrints()
    {
        using var rig = new LifecycleRig();
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance, request => request.Path == "/status" ? new StubReply(200, AwkwardBody) : null);
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port));

        await rig.RunAsync("status");

        Assert.Equal(AwkwardPrinted, rig.Stdout);
    }

    [Fact]
    public async Task Status_PidRunsButHealthzDoesNotAnswer_PrintsTheStopForceHintAndExitsZero()
    {
        using var rig = new LifecycleRig();
        rig.WritePidFile(LifecycleRig.HandleOn(StubDaemon.ClosedPort(), pid: 4242));
        rig.Control.Alive.Add(4242);

        var exit = await rig.RunAsync("status");

        Assert.Equal(0, exit);
        Assert.Equal("dg daemon (pid 4242) does not answer \u2014 run dg daemon stop --force\n", rig.Stdout);
    }

    [Fact]
    public async Task Status_PidFileOfADeadProcess_RemovesTheFileAndSaysSo()
    {
        using var rig = new LifecycleRig();
        rig.WritePidFile(LifecycleRig.HandleOn(StubDaemon.ClosedPort(), pid: 4242));

        var exit = await rig.RunAsync("status");

        Assert.Equal(0, exit);
        Assert.Equal("dg daemon: no live daemon (stale pid file removed)\n", rig.Stdout);
        Assert.False(File.Exists(rig.Paths.PidPath));
    }
}
