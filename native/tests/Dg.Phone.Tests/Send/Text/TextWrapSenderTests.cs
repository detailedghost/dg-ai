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
    public async Task SendAsync_ListenerDropsARequestItRead_SendsThatWrapAndLaterOnesOnItsOwnRelays()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgs").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var (client, served) = await ConnectAsync(root, server);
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
            await first.WaitAsync(TimeSpan.FromSeconds(5), Ct);
            await sender.SendAsync(request, Ct);

            Assert.Equal([request, request], routed);
            Assert.Equal(0, connects);
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task SendAsync_ListenerDropsARequestItRead_AndTheOwnRelaysFail_KeepsTheSendUnconfirmed()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgs").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var (client, served) = await ConnectAsync(root, server);
            await using var sender = new TextWrapSender(
                client,
                static _ => ValueTask.FromResult<LocalClient?>(null),
                new WrapRouter([new Failing()]),
                LocalProtocol.PublishLimit,
                10_000
            );
            var request = new WrapRequest(TestKeys.Wrap(TestKeys.New("to"), "hi", 1_800_000_000), "npub", ["wss://card.example"], true);

            var sending = sender.SendAsync(request, Ct).AsTask();
            await served.ReadAsync(Ct);
            await served.DisposeAsync();
            var outcome = await sending.WaitAsync(TimeSpan.FromSeconds(5), Ct);

            Assert.Equal(["wss://card.example"], outcome.Report.Unconfirmed);
            Assert.True(outcome.Report.ShouldSaveOutgoing);
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task SendAsync_ListenerRefusesTheRequest_AndTheOwnRelaysFail_ReportsTheFailure()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgs").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var (client, served) = await ConnectAsync(root, server);
            await using var _ = served;
            await using var sender = new TextWrapSender(
                client,
                static _ => ValueTask.FromResult<LocalClient?>(null),
                new WrapRouter([new Failing()]),
                LocalProtocol.PublishLimit,
                10_000
            );
            var request = new WrapRequest(TestKeys.Wrap(TestKeys.New("to"), "hi", 1_800_000_000), "npub", ["wss://card.example"], true);

            var sending = sender.SendAsync(request, Ct).AsTask();
            await AnswerAsync(served, "{\"op\":\"publish\",\"ok\":false,\"error\":\"bad-recipient\"}");
            var outcome = await sending.WaitAsync(TimeSpan.FromSeconds(5), Ct);

            Assert.Empty(outcome.Report.Unconfirmed);
            Assert.False(outcome.Report.ShouldSaveOutgoing);
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task SendAsync_WrapTooLargeForTheListener_ReportsTheOwnRelaysFailure()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgs").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var (client, served) = await ConnectAsync(root, server);
            await using var _ = served;
            await using var sender = new TextWrapSender(
                client,
                static _ => ValueTask.FromResult<LocalClient?>(null),
                new WrapRouter([new Failing()]),
                LocalProtocol.PublishLimit,
                10_000
            );
            var request = new WrapRequest(
                TestKeys.Wrap(TestKeys.New("to"), new string('"', 300_000), 1_800_000_000),
                "npub",
                ["wss://card.example"],
                true
            );

            var outcome = await sender.SendAsync(request, Ct);

            Assert.Empty(outcome.Report.Unconfirmed);
            Assert.False(outcome.Report.ShouldSaveOutgoing);
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task PublishAsync_ClientThatSubscribed_RefusesAtOnceAndNothingIsWritten()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgs").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var (client, served) = await ConnectAsync(root, server);
            await using var _ = served;
            await using var __ = client;
            var subscribing = client.SubscribeAsync(Ct).AsTask();
            await AnswerAsync(served, $"{{\"op\":\"{LocalProtocol.SubscribeOp}\",\"ok\":true}}");
            Assert.NotNull(await subscribing.WaitAsync(TimeSpan.FromSeconds(5), Ct));

            var reply = await client.PublishAsync(TestKeys.Wrap(TestKeys.New("to"), "hi", 1_800_000_000), "npub", [], LocalProtocol.Full, null, Ct);

            Assert.False(reply?.Ok);
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Fact]
    public async Task SendAsync_AnEarlierPublishTimedOut_SendsLaterWrapsOnTheOwnRelaysAndKeepsTheirFailure()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgs").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var (first, firstServed) = await ConnectAsync(root, server);
            await using var _ = firstServed;
            LocalClient? second = null;
            LocalConnection? secondServed = null;
            await using var sender = new TextWrapSender(
                first,
                async ct =>
                {
                    var connecting = LocalClient.ConnectAsync(root, ct).AsTask();
                    secondServed = new LocalConnection(await server.AcceptAsync(ct));
                    await AnswerAsync(secondServed, $"{{\"op\":\"hello\",\"ok\":true,\"protocol\":{LocalProtocol.Version}}}");
                    return second = await connecting;
                },
                new WrapRouter([new Failing()]),
                TimeSpan.FromMilliseconds(400),
                10_000
            );
            var request = new WrapRequest(TestKeys.Wrap(TestKeys.New("to"), "hi", 1_800_000_000), "npub", ["wss://card.example"], true);

            var slow = sender.SendAsync(request, Ct).AsTask();
            var fast = sender.SendAsync(request, Ct).AsTask();
            await AnswerAsync(firstServed, "{\"op\":\"publish\",\"ok\":true,\"via\":\"relay\",\"results\":[{\"relay\":\"wss://card.example\",\"status\":\"ok\"}]}");
            await fast.WaitAsync(TimeSpan.FromSeconds(5), Ct);
            await slow.WaitAsync(TimeSpan.FromSeconds(5), Ct);
            var later = await sender.SendAsync(request, Ct);

            Assert.Empty(later.Report.Unconfirmed);
            Assert.False(later.Report.ShouldSaveOutgoing);
            if (secondServed is not null)
                await secondServed.DisposeAsync();
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Theory]
    [InlineData("[null]")]
    [InlineData("[{\"status\":\"ok\"}]")]
    [InlineData("[{\"relay\":\"wss://card.example\"}]")]
    [InlineData("[{\"relay\":\"wss://card.example\",\"status\":\"maybe\"}]")]
    [InlineData("[{\"relay\":\"wss://card.example\",\"status\":\"ok\"},null]")]
    public async Task SendAsync_ListenerAnswersWithABrokenResult_SendsTheWrapOnItsOwnRelays(string results)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgs").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var (client, served) = await ConnectAsync(root, server);
            await using var _ = served;
            List<WrapRequest> routed = [];
            await using var sender = new TextWrapSender(
                client,
                static _ => ValueTask.FromResult<LocalClient?>(null),
                new WrapRouter([new Capture(routed)]),
                LocalProtocol.PublishLimit,
                10_000
            );
            var request = new WrapRequest(TestKeys.Wrap(TestKeys.New("to"), "hi", 1_800_000_000), "npub", ["wss://card.example"], true);

            var sending = sender.SendAsync(request, Ct).AsTask();
            await AnswerAsync(served, $"{{\"op\":\"publish\",\"ok\":true,\"via\":\"relay\",\"results\":{results}}}");
            await sending.WaitAsync(TimeSpan.FromSeconds(5), Ct);

            Assert.Equal([request], routed);
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    [Theory]
    [InlineData("[null]")]
    [InlineData("[{\"peer\":\"npub\"}]")]
    [InlineData("[{\"state\":\"up\"}]")]
    public async Task LinksAsync_ListenerAnswersWithABrokenLink_GivesNoLinks(string links)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        var root = Directory.CreateTempSubdirectory("dgs").FullName;
        try
        {
            await using var server = IpcUnixServer.Bind(LocalEndpoint.SocketPath(root)).Server!;
            var (client, served) = await ConnectAsync(root, server);
            await using var _ = served;
            await using var __ = client;

            var asking = client.LinksAsync(Ct).AsTask();
            await AnswerAsync(served, $"{{\"op\":\"links\",\"ok\":true,\"links\":{links}}}");

            Assert.Null(await asking.WaitAsync(TimeSpan.FromSeconds(5), Ct));
        }
        finally
        {
            Directory.Delete(root, true);
        }
    }

    private static async Task<(LocalClient Client, LocalConnection Served)> ConnectAsync(string root, IpcUnixServer server)
    {
        var connecting = LocalClient.ConnectAsync(root, Ct).AsTask();
        var served = new LocalConnection(await server.AcceptAsync(Ct));
        await AnswerAsync(served, $"{{\"op\":\"hello\",\"ok\":true,\"protocol\":{LocalProtocol.Version}}}");
        return ((await connecting)!, served);
    }

    private static async Task AnswerAsync(LocalConnection served, string json)
    {
        var asked = (await served.ReadAsync(Ct))!.Value;
        await served.WriteAsync(FrameFlags.Response, asked.Header.RequestId, System.Text.Encoding.UTF8.GetBytes(json), Ct);
    }

    private sealed class Failing : IWrapRoute
    {
        public ValueTask<WrapOutcome?> TrySendAsync(WrapRequest request, CancellationToken cancellationToken) =>
            ValueTask.FromResult<WrapOutcome?>(
                new WrapOutcome(
                    RouteVia.Relay,
                    new PublishReport(
                        [],
                        [],
                        [new RelayFailure("wss://card.example", "down")],
                        [new RelayResult("wss://card.example", RelayStatus.Rejected, "down")]
                    )
                )
            );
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
