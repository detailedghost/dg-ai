using System.Runtime.Versioning;
using Dg.Core.Plugins.Contract;
using Dg.Core.Transport.Ipc;
using Dg.Phone.Local;
using Dg.Phone.Relay;
using Dg.Phone.Send;
using Dg.Phone.Send.Text;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Send.Text;

[UnsupportedOSPlatform("windows")]
public sealed class TextWrapSenderTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public void ListenerLimit_NotSet_IsTheLongestPublishOfTheListener() =>
        Assert.Equal(LocalProtocol.PublishLimit, new TextSeams().ListenerLimit);

    [Fact]
    public async Task SendAsync_ListenerDropsARequestItRead_LaterWrapsGoToTheRouter()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgs").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var connecting = LocalClient.ConnectAsync(root, Ct).AsTask();
            var served = new LocalConnection(await server.AcceptAsync(Ct));
            var hello = (await served.ReadAsync(Ct))!.Value;
            await served.WriteAsync(
                FrameFlags.Response,
                hello.Header.RequestId,
                LocalJson.Write(new LocalReply { Op = LocalProtocol.HelloOp, Ok = true, Protocol = LocalProtocol.Version }),
                Ct
            );
            var client = await connecting;
            var connects = 0;
            List<WrapRequest> routed = [];
            await using var sender = new TextWrapSender(
                client,
                _ =>
                {
                    connects++;
                    return ValueTask.FromResult<LocalClient?>(null);
                },
                new WrapRouter([new Capture(routed)]),
                LocalProtocol.PublishLimit,
                10_000
            );
            var to = TestKeys.New("to");
            var request = new WrapRequest(TestKeys.Wrap(to, "hi", 1_800_000_000), "npub", ["wss://card.example"], true);

            var first = sender.SendAsync(request, Ct).AsTask();
            await served.ReadAsync(Ct);
            await served.DisposeAsync();
            var lost = await first.WaitAsync(TimeSpan.FromSeconds(5), Ct);
            await sender.SendAsync(request, Ct);

            Assert.Equal(["wss://card.example"], lost.Report.Unconfirmed);
            Assert.Single(routed);
            Assert.Equal(0, connects);
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    private sealed class Capture(List<WrapRequest> seen) : IWrapRoute
    {
        public ValueTask<WrapOutcome?> TrySendAsync(WrapRequest request, CancellationToken cancellationToken)
        {
            seen.Add(request);
            return ValueTask.FromResult<WrapOutcome?>(new WrapOutcome(RouteVia.Relay, new PublishReport([], [], [], [])));
        }
    }
}
