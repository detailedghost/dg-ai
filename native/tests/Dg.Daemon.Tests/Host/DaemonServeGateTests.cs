using Dg.Core.Abstractions;
using Dg.Core.Output;

namespace Dg.Daemon.Tests.Host;

public sealed class DaemonServeGateTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-daemon-gate-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("0")]
    [InlineData("true")]
    [InlineData(" 1")]
    [InlineData("11")]
    public async Task Serve_NativeFlagNotOne_ReturnsNotNativeWithoutBinding(string? flag)
    {
        var port = ServeHarness.FreePort();
        var command = ServeHarness.ServeCommand(ServeHarness.Env(_root, port, flag));
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));

        var exit = await command.RunAsync(ReadOnlyMemory<string>.Empty, cts.Token);

        Assert.Equal(ExitCodes.NotNative, exit);
        using var probe = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, port);
        probe.Start();
    }

    [Fact]
    public async Task Serve_PortAlreadyBoundWithNoLiveDaemon_ReportsOnTheErrorSinkAndExits2()
    {
        var port = ServeHarness.FreePort();
        using var occupant = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, port);
        occupant.Start();
        var env = ServeHarness.Env(_root, port, "1");
        using var stderr = new MemoryStream();
        var command = Array.Find(
            DaemonCommands.Create(env, new OutputWriter(stderr), FakeCoreRunner.Stamping(env)),
            static c => c.Name == "daemon serve"
        )!;
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));

        var exit = await command.RunAsync(ReadOnlyMemory<string>.Empty, cts.Token);

        Assert.Equal(2, exit);
        Assert.StartsWith("dg daemon: no available port in the configured range (", System.Text.Encoding.UTF8.GetString(stderr.ToArray()));
    }

    [Fact]
    public void Create_RegistersDaemonServeByName()
    {
        var command = ServeHarness.ServeCommand(ServeHarness.Env(_root, ServeHarness.FreePort(), null));

        Assert.Equal("daemon serve", command.Name);
    }
}
