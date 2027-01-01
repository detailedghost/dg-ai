using System.Net.Security;
using System.Net.WebSockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using Dg.Phone.Direct;
using Dg.Phone.Direct.Link;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Direct;

public sealed class LinkStackTests : IDisposable
{
    private static readonly KeyEntry Key = TestKeys.New();

    private readonly ManualTime _time = new();
    private readonly RecordingPipeline _clientInbox = new();
    private readonly RecordingPipeline _serverInbox = new();
    private readonly LinkSide _client;
    private readonly LinkSide _server;

    public LinkStackTests()
    {
        Assert.SkipUnless(DirectLinks.IsSupported, "no direct link on Windows");
        _client = new LinkSide(_time, _clientInbox, Key);
        _server = new LinkSide(_time, _serverInbox, Key);
    }

    private static CancellationToken Token => TestContext.Current.CancellationToken;

    public void Dispose()
    {
        _client.Dispose();
        _server.Dispose();
    }

    [Fact]
    public async Task SendAsync_BothWays_StoresTheEventAndAnswersOk()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;
        var up = LinkRig.Wrap(Key, "up");
        var down = LinkRig.Wrap(Key, "down");

        var acks = await Task.WhenAll(
            client.SendAsync(up, LinkRig.Confirm, Token),
            server.SendAsync(down, LinkRig.Confirm, Token)
        );

        Assert.All(acks, ack => Assert.Equal(new PublishAck(true), ack));
        Assert.Equal(up.Id, Assert.Single(_serverInbox.Live).Id);
        Assert.Equal(down.Id, Assert.Single(_clientInbox.Live).Id);
    }

    [Fact]
    public async Task SendAsync_LargeEventsBothWaysAtOnce_DoNotBlockEachOther()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;
        var text = new string('x', 200_000);

        var acks = await Task.WhenAll(
                Enumerable
                    .Range(0, 8)
                    .Select(i =>
                        (i % 2 == 0 ? client : server).SendAsync(
                            LinkRig.Wrap(Key, text),
                            LinkRig.Confirm,
                            Token
                        )
                    )
            )
            .WaitAsync(TimeSpan.FromSeconds(30), Token);

        Assert.All(acks, ack => Assert.True(ack.Accepted));
    }

    [Fact]
    public async Task OpenAsync_ClientHasAnotherCertificate_FailsAndReadsNoFrame()
    {
        using var other = new LinkSide(_time, _clientInbox, Key);
        var (near, far) = MemoryDuplex.Pair();
        var open = OpenServerAsync(far);

        await SendEarlyAsync(near, other);

        await Assert.ThrowsAsync<AuthenticationException>(() => open);
        Assert.Empty(_serverInbox.Live);
        Assert.True(far.Disposed);
    }

    [Fact]
    public async Task OpenAsync_ClientHasNoCertificate_FailsAndReadsNoFrame()
    {
        var (near, far) = MemoryDuplex.Pair();
        var open = OpenServerAsync(far);

        await SendEarlyAsync(near, null);

        await Assert.ThrowsAsync<AuthenticationException>(() => open);
        Assert.Empty(_serverInbox.Live);
        Assert.True(far.Disposed);
    }

    [Fact]
    public async Task OpenAsync_ServerHasAnotherCertificate_FailsOnTheClientBeforeTheUpgrade()
    {
        using var other = new LinkSide(_time, _serverInbox, Key);
        var (near, far) = MemoryDuplex.Pair();
        var server = LinkStack.OpenAsync(
            far,
            LinkRole.Server,
            _client.Certificate.Fingerprint,
            other.Options,
            Token
        );

        await Assert.ThrowsAsync<AuthenticationException>(() =>
            LinkStack.OpenAsync(
                near,
                LinkRole.Client,
                _server.Certificate.Fingerprint,
                _client.Options,
                Token
            )
        );

        await Assert.ThrowsAnyAsync<Exception>(() => server);
        Assert.True(near.Disposed);
        Assert.True(far.Disposed);
        Assert.Empty(_serverInbox.Live);
    }

    [Theory]
    [InlineData("")]
    [InlineData("abcd")]
    [InlineData("zz")]
    public async Task OpenAsync_FingerprintIsNotASha256Hash_IsRefused(string fingerprint)
    {
        var (near, _) = MemoryDuplex.Pair();

        await Assert.ThrowsAsync<ArgumentException>(() =>
            LinkStack.OpenAsync(near, LinkRole.Client, fingerprint, _client.Options, Token)
        );

        Assert.True(near.Disposed);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task OpenAsync_PeerSendsNothing_ClosesAtFiveSeconds(bool asClient)
    {
        var (near, _) = MemoryDuplex.Pair();
        var open = LinkStack.OpenAsync(
            near,
            asClient ? LinkRole.Client : LinkRole.Server,
            _server.Certificate.Fingerprint,
            _client.Options,
            Token
        );
        await _time.WaitForTimerAsync(TimeSpan.FromSeconds(5));

        _time.Advance(TimeSpan.FromMilliseconds(4999));
        await Task.Delay(50, Token);
        Assert.False(open.IsCompleted);
        Assert.False(near.Disposed);

        _time.Advance(TimeSpan.FromMilliseconds(1));
        await Assert.ThrowsAsync<TimeoutException>(() =>
            open.WaitAsync(TimeSpan.FromSeconds(10), Token)
        );
        Assert.True(near.Disposed);
    }

    [Fact]
    public async Task OpenAsync_PeerStopsAfterTls_ClosesAtFiveSeconds()
    {
        var (near, far) = MemoryDuplex.Pair();
        var open = OpenServerAsync(far);
        await using var tls = await LinkRig.ConnectTlsAsync(
            near,
            _client.Certificate.Certificate
        );
        await tls.WriteAsync("GET /half"u8.ToArray(), Token);

        _time.Advance(LinkStack.OpenLimit);

        await Assert.ThrowsAsync<TimeoutException>(() =>
            open.WaitAsync(TimeSpan.FromSeconds(10), Token)
        );
        Assert.True(far.Disposed);
    }

    [Theory]
    [InlineData("GET / HTTP/1.1", "POST / HTTP/1.1")]
    [InlineData("GET / ", "GET /other ")]
    [InlineData("Host: dg\r\n", "")]
    [InlineData("Connection: Upgrade", "Connection: close")]
    [InlineData("Version: 13", "Version: 12")]
    [InlineData("Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n", "")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAA==", "AAAA")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAA==", "not base64")]
    [InlineData("Host: dg", "Host: dg\r\nHost: dg")]
    public async Task OpenAsync_BadUpgradeRequest_IsRefused(string part, string replacement)
    {
        const string Good =
            "GET / HTTP/1.1\r\nHost: dg\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\nSec-WebSocket-Version: 13\r\n\r\n";
        Assert.Contains(part, Good, StringComparison.Ordinal);
        var head = Good
            .Replace(part, replacement, StringComparison.Ordinal)
            .Replace(" / ", $" {_client.PathTo(_server)} ", StringComparison.Ordinal);
        var (near, far) = MemoryDuplex.Pair();
        var open = OpenServerAsync(far);
        await using var tls = await LinkRig.ConnectTlsAsync(
            near,
            _client.Certificate.Certificate
        );

        await tls.WriteAsync(Encoding.ASCII.GetBytes(head), Token);

        await Assert.ThrowsAsync<WebSocketException>(() => open);
        Assert.True(far.Disposed);
    }

    [Fact]
    public async Task OpenAsync_ClientHasAnotherViewOfTheIdentities_IsRefusedOnBothSides()
    {
        var (near, far) = MemoryDuplex.Pair();
        var server = OpenServerAsync(far);
        var client = LinkStack.OpenAsync(
            near,
            LinkRole.Client,
            _server.Certificate.Fingerprint,
            _client.Options with
            {
                Identity = new LinkIdentity(new string('a', 64), new string('c', 64), new string('b', 32)),
            },
            Token
        );

        await Assert.ThrowsAsync<WebSocketException>(() => server);
        await Assert.ThrowsAnyAsync<Exception>(() => client);
    }

    [Fact]
    public async Task OpenAsync_PeerOffersTls12Only_OpensWithAForwardSecretSuite()
    {
        var (near, far) = MemoryDuplex.Pair();
        var open = OpenServerAsync(far);
        await using var tls = await LinkRig.ConnectTlsAsync(
            near,
            _client.Certificate.Certificate,
            SslProtocols.Tls12
        );
        using var socket = await Dg.Core.Transport.WebSockets.WebSocketHandshake.ConnectAsync(
            tls,
            "dg",
            _client.PathTo(_server),
            Token
        );
        await using var server = await open;

        Assert.Equal(SslProtocols.Tls12, tls.SslProtocol);
        Assert.True(LinkTls.IsForwardSecret(tls.SslProtocol, tls.NegotiatedCipherSuite));
    }

    [Theory]
    [InlineData(SslProtocols.Tls13, TlsCipherSuite.TLS_AES_128_GCM_SHA256, true)]
    [InlineData(SslProtocols.Tls12, TlsCipherSuite.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384, true)]
    [InlineData(SslProtocols.Tls12, TlsCipherSuite.TLS_RSA_WITH_AES_256_GCM_SHA384, false)]
    [InlineData(SslProtocols.Tls12, TlsCipherSuite.TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA, false)]
    [InlineData(SslProtocols.None, TlsCipherSuite.TLS_AES_128_GCM_SHA256, false)]
    public void IsForwardSecret_EachSuite_AllowsTls13AndEcdheOnly(
        SslProtocols protocol,
        TlsCipherSuite suite,
        bool allowed
    ) => Assert.Equal(allowed, LinkTls.IsForwardSecret(protocol, suite));

    [Fact]
    public async Task Receive_EventWithABadSignature_AnswersOkFalseAndKeepsTheLink()
    {
        var (server, peer) = await LinkRig.OpenRawAsync(_server, _client);
        await using var _ = server;
        using var __ = peer;
        var good = LinkRig.Wrap(Key, "good");
        var bad = good with { Sig = new string('0', 128) };

        await LinkRig.SendAsync(peer, LinkRig.EventFrame(bad));
        var refused = await LinkRig.ReceiveAsync(peer);
        await LinkRig.SendAsync(peer, LinkRig.EventFrame(good));
        var accepted = await LinkRig.ReceiveAsync(peer);

        Assert.Equal($"""["OK","{bad.Id}",false,"invalid: bad signature"]""", refused);
        Assert.Equal($"""["OK","{good.Id}",true,""]""", accepted);
        Assert.Single(_serverInbox.Live);
    }

    [Fact]
    public async Task Receive_EventOfAnotherKind_AnswersOkFalseAndIsNotAdmitted()
    {
        var (server, peer) = await LinkRig.OpenRawAsync(_server, _client);
        await using var _ = server;
        using var __ = peer;
        var value = LinkRig.Wrap(Key, "ephemeral") with { Kind = NostrKinds.EphemeralGiftWrap };

        await LinkRig.SendAsync(peer, LinkRig.EventFrame(value));

        Assert.Contains("false,\"blocked", await LinkRig.ReceiveAsync(peer));
        Assert.Empty(_serverInbox.Live);
    }

    [Fact]
    public async Task Receive_StrangerOrFailedStore_AnswersOkFalse()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;

        _serverInbox.Verdict = static _ => LiveVerdict.Stranger;
        var stranger = await client.SendAsync(LinkRig.Wrap(Key, "a"), LinkRig.Confirm, Token);
        _serverInbox.Verdict = static _ => throw new InvalidOperationException("private detail");
        var failed = await client.SendAsync(LinkRig.Wrap(Key, "b"), LinkRig.Confirm, Token);

        Assert.Equal(new PublishAck(false, "blocked: not admitted"), stranger);
        Assert.Equal(new PublishAck(false, "error: not stored"), failed);
    }

    [Theory]
    [InlineData("""["REQ","a",{}]""")]
    [InlineData("""["CLOSED","a","b"]""")]
    [InlineData("""["EOSE","a"]""")]
    [InlineData("""["NOTICE","a"]""")]
    [InlineData("""["EVENT","sub",{}]""")]
    [InlineData("""["OK","a",true]""")]
    [InlineData("""["OK","a",true,"stored" """)]
    [InlineData("""["OK","a",true,"stored"] x""")]
    [InlineData("""["OK","a",true,"stored",1]""")]
    [InlineData("""["EVENT",{}]""")]
    [InlineData("not json")]
    [InlineData("")]
    public async Task Receive_FrameThatIsNotEventOrOk_ClosesTheLink(string text)
    {
        var (server, peer) = await LinkRig.OpenRawAsync(_server, _client);
        await using var _ = server;
        using var __ = peer;

        await LinkRig.SendAsync(peer, text);

        await LinkRig.EndsAsync(server);
        Assert.Empty(_serverInbox.Live);
    }

    [Fact]
    public async Task Receive_BinaryFrame_ClosesTheLink()
    {
        var (server, peer) = await LinkRig.OpenRawAsync(_server, _client);
        await using var _ = server;
        using var __ = peer;

        await peer.SendAsync(
            Encoding.UTF8.GetBytes(LinkRig.EventFrame(LinkRig.Wrap(Key, "binary"))),
            WebSocketMessageType.Binary,
            true,
            Token
        );

        await LinkRig.EndsAsync(server);
        Assert.Empty(_serverInbox.Live);
    }

    [Fact]
    public async Task Receive_MessageOverTheLimitWithNoEnd_ClosesTheLink()
    {
        var (server, peer) = await LinkRig.OpenRawAsync(_server, _client);
        await using var _ = server;
        using var __ = peer;
        var part = new byte[LinkStack.MaxMessageBytes / 4];
        part.AsSpan().Fill((byte)' ');

        var flood = Task.Run(
            async () =>
            {
                for (var i = 0; i < 5; i++)
                    await peer.SendAsync(part, WebSocketMessageType.Text, false, Token);
            },
            Token
        );

        await LinkRig.EndsAsync(server);
        await Assert.ThrowsAnyAsync<Exception>(async () =>
        {
            await flood;
            await LinkRig.ReceiveAsync(peer);
        });
    }

    [Fact]
    public async Task SendAsync_EventOverTheLimit_IsRefusedAndKeepsTheLink()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;
        var small = LinkRig.Wrap(Key, "small");
        var large = small with { Content = new string('a', LinkStack.MaxMessageBytes) };

        var refused = await client.SendAsync(large, LinkRig.Confirm, Token);
        var accepted = await client.SendAsync(small, LinkRig.Confirm, Token);

        Assert.Equal(new PublishAck(false, "event too large"), refused);
        Assert.True(accepted.Accepted);
    }

    [Fact]
    public async Task SendAsync_TruncatedOk_IsNotADelivery()
    {
        var (server, peer) = await LinkRig.OpenRawAsync(_server, _client);
        await using var _ = server;
        using var __ = peer;
        var value = LinkRig.Wrap(Key, "pending");
        var send = server.SendAsync(value, LinkRig.Confirm, Token);
        await LinkRig.ReceiveAsync(peer);

        await LinkRig.SendAsync(peer, $"[\"OK\",\"{value.Id}\",true,\"stored\"");

        Assert.False((await send.WaitAsync(TimeSpan.FromSeconds(10), Token)).Accepted);
    }

    [Fact]
    public async Task SendAsync_AlreadyCanceled_SendsNothing()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;
        var next = LinkRig.Wrap(Key, "next");

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            client.SendAsync(LinkRig.Wrap(Key, "no"), LinkRig.Confirm, new CancellationToken(true))
        );
        await client.SendAsync(next, LinkRig.Confirm, Token);

        Assert.Equal(next.Id, Assert.Single(_serverInbox.Live).Id);
    }

    [Fact]
    public async Task SendAsync_PeerGivesNoOk_TimesOut()
    {
        var (server, peer) = await LinkRig.OpenRawAsync(_server, _client);
        await using var _ = server;
        using var __ = peer;

        var send = server.SendAsync(LinkRig.Wrap(Key, "silent"), LinkRig.Confirm, Token);
        await _time.WaitForTimerAsync(LinkRig.Confirm);
        _time.Advance(LinkRig.Confirm);

        Assert.Equal(new PublishAck(false, "publish timed out"), await send);
    }

    [Fact]
    public async Task Receive_WrapOlderThanTheRelaySince_AnswersOkFalseAndIsNotAdmitted()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;
        var edge = ManualTime.Start - PhoneDb.LookbackSeconds - RelaySince.MarginSeconds;
        var kept = TestKeys.Wrap(Key, "edge", ManualTime.Start, wrapAt: edge);
        var old = TestKeys.Wrap(Key, "old", ManualTime.Start, wrapAt: edge - 1);

        var first = await client.SendAsync(kept, LinkRig.Confirm, Token);
        var second = await client.SendAsync(old, LinkRig.Confirm, Token);

        Assert.True(first.Accepted);
        Assert.False(second.Accepted);
        Assert.Equal(kept.Id, Assert.Single(_serverInbox.Live).Id);
    }

    [Fact]
    public async Task Receive_WrapForAnotherKey_AnswersOkFalseAndIsNotAdmitted()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;

        var ack = await client.SendAsync(
            LinkRig.Wrap(TestKeys.New(), "other"),
            LinkRig.Confirm,
            Token
        );

        Assert.False(ack.Accepted);
        Assert.Empty(_serverInbox.Live);
    }

    [Fact]
    public async Task Receive_SameWrapTwice_AnswersOkTrueAndAsksThePipelineOnce()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;
        var wrap = LinkRig.Wrap(Key, "again");

        var first = await client.SendAsync(wrap, LinkRig.Confirm, Token);
        var second = await client.SendAsync(wrap, LinkRig.Confirm, Token);

        Assert.True(first.Accepted);
        Assert.True(second.Accepted);
        Assert.Single(_serverInbox.Live);
    }

    [Fact]
    public async Task Receive_SameWrapOnANewLinkWithTheSharedSeen_AsksThePipelineOnce()
    {
        var wrap = LinkRig.Wrap(Key, "again");
        for (var i = 0; i < 2; i++)
        {
            var (client, server) = await LinkRig.OpenAsync(_client, _server);
            await using var _ = client;
            await using var __ = server;

            Assert.True((await client.SendAsync(wrap, LinkRig.Confirm, Token)).Accepted);
        }

        Assert.Single(_serverInbox.Live);
    }

    [Fact]
    public async Task Receive_WrapThatWasNotStored_IsAskedAgain()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;
        var wrap = LinkRig.Wrap(Key, "retry");
        _serverInbox.Verdict = static _ => throw new InvalidOperationException();
        var failed = await client.SendAsync(wrap, LinkRig.Confirm, Token);
        _serverInbox.Verdict = null;

        var retried = await client.SendAsync(wrap, LinkRig.Confirm, Token);

        Assert.False(failed.Accepted);
        Assert.True(retried.Accepted);
    }

    [Fact]
    public async Task Receive_MoreEventsThanTheRateLimit_AreRefusedUntilTheNextWindow()
    {
        var (client, server) = await LinkRig.OpenAsync(_client, _server);
        await using var _ = client;
        await using var __ = server;
        var wrap = LinkRig.Wrap(Key, "flood");
        for (var i = 0; i < 300; i++)
            Assert.True((await client.SendAsync(wrap, LinkRig.Confirm, Token)).Accepted);

        var over = await client.SendAsync(wrap, LinkRig.Confirm, Token);
        while (_time.Pending().Count > 0)
            await Task.Delay(1, Token);
        _time.Advance(TimeSpan.FromMinutes(1));
        var later = await client.SendAsync(wrap, LinkRig.Confirm, Token);

        Assert.Equal(new PublishAck(false, "rate-limited: too many events"), over);
        Assert.True(later.Accepted);
    }

    [Fact]
    public async Task SendAsync_QueueOverItsByteLimit_IsBusyUntilThePeerReads()
    {
        var (server, peer) = await LinkRig.OpenRawAsync(_server, _client);
        await using var _ = server;
        using var __ = peer;
        var body = new string('a', 1_000_000);
        var sends = Enumerable
            .Range(0, 4)
            .Select(_ => server.SendAsync(Large(body), LinkRig.Confirm, Token))
            .ToList();

        var over = server.SendAsync(Large(body), LinkRig.Confirm, Token);
        await Task.WhenAny(over, Task.Delay(500, Token));
        Assert.True(over.IsCompleted);
        Assert.Equal(new PublishAck(false, "direct link busy"), await over);

        for (var i = 0; i < 4; i++)
            await LinkRig.ReceiveAsync(peer);
        var last = Large(body);
        sends.Add(server.SendAsync(last, LinkRig.Confirm, Token));
        Assert.Equal(LinkRig.EventFrame(last), await LinkRig.ReceiveAsync(peer));
        await server.DisposeAsync();
        await Task.WhenAll(sends);
    }

    [Fact]
    public async Task SendAsync_PeerStopsReading_ClosesTheLinkAtTheWriteLimit()
    {
        var (server, peer) = await LinkRig.OpenRawAsync(_server, _client);
        await using var _ = server;
        using var __ = peer;
        var send = server.SendAsync(
            Large(new string('a', 1_000_000)),
            TimeSpan.FromMinutes(5),
            Token
        );
        await _time.WaitForTimerAsync(RelayTimings.PingWithin);

        _time.Advance(RelayTimings.PingWithin);

        await LinkRig.EndsAsync(server);
        Assert.Equal(new PublishAck(false, LinkStack.Closed), await send);
    }

    [Fact]
    public async Task SendAsync_CanceledWhileQueued_IsNeverSent()
    {
        var (server, peer) = await LinkRig.OpenRawAsync(_server, _client);
        await using var _ = server;
        using var __ = peer;
        using var cancel = new CancellationTokenSource();
        var large = LinkRig.Wrap(Key, new string('x', 200_000));
        var last = LinkRig.Wrap(Key, "last");
        var blocked = server.SendAsync(large, LinkRig.Confirm, Token);
        var queued = server.SendAsync(LinkRig.Wrap(Key, "queued"), LinkRig.Confirm, cancel.Token);

        await cancel.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => queued);
        var sent = server.SendAsync(last, LinkRig.Confirm, Token);

        Assert.Equal(LinkRig.EventFrame(large), await LinkRig.ReceiveAsync(peer));
        Assert.Equal(LinkRig.EventFrame(last), await LinkRig.ReceiveAsync(peer));
        await server.DisposeAsync();
        await Task.WhenAll(blocked, sent);
    }

    [Fact]
    public async Task SendAsync_PeerGoesAway_EndsTheWaitAndRefusesTheNextSend()
    {
        var (server, peer) = await LinkRig.OpenRawAsync(_server, _client);
        await using var _ = server;
        var send = server.SendAsync(LinkRig.Wrap(Key, "lost"), LinkRig.Confirm, Token);
        await LinkRig.ReceiveAsync(peer);

        peer.Abort();

        var closed = new PublishAck(false, LinkStack.Closed);
        Assert.Equal(closed, await send.WaitAsync(TimeSpan.FromSeconds(10), Token));
        await LinkRig.EndsAsync(server);
        Assert.Equal(
            closed,
            await server.SendAsync(LinkRig.Wrap(Key, "late"), LinkRig.Confirm, Token)
        );
    }

    [Fact]
    public void Create_EachCertificate_IsNewAndItsSubjectHoldsNoIdentity()
    {
        using var other = LinkCertificate.Create(_time);

        Assert.NotEqual(_client.Certificate.Fingerprint, other.Fingerprint);
        Assert.Equal("CN=dg", other.Certificate.Subject);
        Assert.Equal(
            Convert.ToHexStringLower(SHA256.HashData(other.Certificate.RawData)),
            other.Fingerprint
        );
    }

    private static NostrEvent Large(string body) =>
        LinkRig.Wrap(Key, "large") with
        {
            Content = body,
        };

    private Task<LinkStack> OpenServerAsync(MemoryDuplex stream) =>
        LinkStack.OpenAsync(
            stream,
            LinkRole.Server,
            _client.Certificate.Fingerprint,
            _server.Options,
            Token
        );

    private static async Task SendEarlyAsync(MemoryDuplex stream, LinkSide? peer)
    {
        try
        {
            var tls = await LinkRig.ConnectTlsAsync(stream, peer?.Certificate.Certificate);
            using var socket =
                await Dg.Core.Transport.WebSockets.WebSocketHandshake.ConnectAsync(
                    tls,
                    "dg",
                    "/early",
                    Token
                );
            await LinkRig.SendAsync(socket, LinkRig.EventFrame(LinkRig.Wrap(Key, "early")));
        }
        catch (Exception e)
            when (e is AuthenticationException or IOException or WebSocketException) { }
    }
}
