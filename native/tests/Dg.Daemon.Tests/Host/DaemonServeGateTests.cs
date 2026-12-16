using Dg.Core.Abstractions;
using Dg.Core.Output;

namespace Dg.Daemon.Tests.Host;

public sealed class DaemonServeGateTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-daemon-gate-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    [Theory]
    [InlineData("0")]
    public async Task Serve_NativeFlagZero_ReturnsNotNativeWithoutBinding(string? flag)
    {
        var port = ServeHarness.FreePort();
        var command = ServeHarness.ServeCommand(ServeHarness.Env(_root, port, flag));
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));

        var exit = await command.RunAsync(ReadOnlyMemory<string>.Empty, cts.Token);

        Assert.Equal(ExitCodes.NotNative, exit);
        using var probe = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, port);
        probe.Start();
    }

    [Theory]
    [InlineData("0", null)]
    [InlineData(null, "[daemon]\nnative = false\n")]
    public async Task Serve_OpenBreakerWithTheGateOff_PrintsNoBreakerLineAndAddsNoStartTime(string? flag, string? config)
    {
        var port = ServeHarness.FreePort();
        var env = ServeHarness.Env(_root, port, flag);
        var paths = Dg.Core.Paths.DgPaths.Resolve(Dg.Core.Paths.DgPathSeams.Current(env)).GetOrThrow();
        Directory.CreateDirectory(paths.DaemonDir);
        var seeded = $$"""{"version":"{{DaemonBuild.PackageVersion}}","starts":[1],"open":true}""";
        File.WriteAllText(Path.Combine(paths.DaemonDir, "native-starts.json"), seeded);
        if (config is not null)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(paths.ConfigTomlPath)!);
            File.WriteAllText(paths.ConfigTomlPath, config);
        }
        using var stderr = new MemoryStream();
        var command = ServeHarness.ServeCommand(env, stderr);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));

        var exit = await command.RunAsync(ReadOnlyMemory<string>.Empty, cts.Token);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal("", System.Text.Encoding.UTF8.GetString(stderr.ToArray()));
        Assert.Equal(seeded, File.ReadAllText(Path.Combine(paths.DaemonDir, "native-starts.json")));
    }

    [Fact]
    public async Task Serve_OpenBreakerOnTheDefaultGate_ReturnsNotNativeWithTheBreakerLineOnTheErrorSink()
    {
        var port = ServeHarness.FreePort();
        var env = ServeHarness.Env(_root, port, null);
        var paths = Dg.Core.Paths.DgPaths.Resolve(Dg.Core.Paths.DgPathSeams.Current(env)).GetOrThrow();
        Directory.CreateDirectory(paths.DaemonDir);
        File.WriteAllText(
            Path.Combine(paths.DaemonDir, "native-starts.json"),
            $$"""{"version":"{{DaemonBuild.PackageVersion}}","starts":[1],"open":true}"""
        );
        using var stderr = new MemoryStream();
        var command = ServeHarness.ServeCommand(env, stderr);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));

        var exit = await command.RunAsync(ReadOnlyMemory<string>.Empty, cts.Token);

        Assert.Equal(ExitCodes.NotNative, exit);
        Assert.Equal(
            "dg daemon: the native daemon failed to start 3 times in 10 minutes; running the Bun daemon. Set DG_DAEMON_NATIVE=1 to try again.\n",
            System.Text.Encoding.UTF8.GetString(stderr.ToArray())
        );
    }

    [Fact]
    public async Task Serve_PortAlreadyBoundWithNoLiveDaemon_ReportsOnTheErrorSinkAndExits2()
    {
        var port = ServeHarness.FreePort();
        using var occupant = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, port);
        occupant.Start();
        var env = ServeHarness.Env(_root, port, "1");
        using var stderr = new MemoryStream();
        var command = ServeHarness.ServeCommand(env, stderr);
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));

        var exit = await command.RunAsync(ReadOnlyMemory<string>.Empty, cts.Token);

        Assert.Equal(2, exit);
        Assert.StartsWith("dg daemon: no available port in the configured range (", System.Text.Encoding.UTF8.GetString(stderr.ToArray()));
    }
}
