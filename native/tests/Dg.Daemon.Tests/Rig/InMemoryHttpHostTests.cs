using System.Net.Sockets;

namespace Dg.Daemon.Tests.Rig;

public sealed class InMemoryHttpHostTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);

    private sealed class FixedHandler : IDaemonHandler
    {
        public ValueTask<DaemonResponse> HandleAsync(DaemonRequest request, CancellationToken ct) =>
            ValueTask.FromResult(DaemonResponse.Text(200, request.Path));

        public ValueTask OnSocketAsync(DaemonRequest request, IDaemonSocket socket, CancellationToken ct) => ValueTask.CompletedTask;
    }

    private static DaemonRequest Request(string path) =>
        new("GET", path, new Dictionary<string, string>(), ReadOnlyMemory<byte>.Empty);

    [Fact]
    public async Task SendAsync_AfterServeStarts_ReachesTheHandler()
    {
        await using var host = new InMemoryHttpHost();
        using var cts = new CancellationTokenSource();
        host.Bind(4100);
        var serving = host.ServeAsync(new FixedHandler(), cts.Token);

        var response = await host.SendAsync(Request("/echo"), TestContext.Current.CancellationToken).WaitAsync(Limit, TestContext.Current.CancellationToken);
        await cts.CancelAsync();
        await serving.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal("/echo", System.Text.Encoding.UTF8.GetString(response.Body.Span));
        Assert.Equal(4100, host.BoundPort);
    }

    [Fact]
    public void Bind_TakenPort_ThrowsAddressInUse()
    {
        var host = new InMemoryHttpHost();
        host.Taking(4100);

        var failure = Assert.Throws<SocketException>(() => host.Bind(4100));

        Assert.Equal(SocketError.AddressAlreadyInUse, failure.SocketErrorCode);
        Assert.Null(host.BoundPort);
    }
}
