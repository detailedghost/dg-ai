using System.Net.Security;
using System.Net.WebSockets;
using System.Security.Authentication;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using Dg.Core.Transport.WebSockets;
using Dg.Phone.Direct;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Direct;

internal sealed class LinkSide(TimeProvider time, IInboxPipeline pipeline, params KeyEntry[] keys)
    : IDisposable
{
    private readonly LinkSeen _seen = new();

    public LinkCertificate Certificate { get; } = LinkCertificate.Create(time);

    private static readonly LinkIdentity Identity = new(
        new string('a', 64),
        new string('a', 64),
        new string('b', 32)
    );

    /// <summary>The upgrade path of this side as the TLS client of the server.</summary>
    public string PathTo(LinkSide server) =>
        LinkBinding.PathFor(
            LinkRole.Client,
            Identity,
            Certificate.Fingerprint,
            server.Certificate.Fingerprint
        );

    public LinkOptions Options =>
        new()
        {
            Identity = Identity,
            Certificate = Certificate,
            Pipeline = pipeline,
            Keys = () => keys,
            Time = time,
            Seen = _seen,
        };

    public void Dispose() => Certificate.Dispose();
}

internal static class LinkRig
{
    public static readonly TimeSpan Confirm = TimeSpan.FromSeconds(2);

    private static CancellationToken Token => TestContext.Current.CancellationToken;

    public static async Task<(LinkStack Client, LinkStack Server)> OpenAsync(
        LinkSide client,
        LinkSide server
    )
    {
        var (near, far) = MemoryDuplex.Pair();
        var opened = await Task.WhenAll(
            LinkStack.OpenAsync(
                near,
                LinkRole.Client,
                server.Certificate.Fingerprint,
                client.Options,
                Token
            ),
            LinkStack.OpenAsync(
                far,
                LinkRole.Server,
                client.Certificate.Fingerprint,
                server.Options,
                Token
            )
        );
        return (opened[0], opened[1]);
    }

    public static async Task<(LinkStack Server, WebSocket Peer)> OpenRawAsync(
        LinkSide server,
        LinkSide peer
    )
    {
        var (near, far) = MemoryDuplex.Pair();
        var open = LinkStack.OpenAsync(
            far,
            LinkRole.Server,
            peer.Certificate.Fingerprint,
            server.Options,
            Token
        );
        var tls = await ConnectTlsAsync(near, peer.Certificate.Certificate);
        var socket = await WebSocketHandshake.ConnectAsync(tls, "dg", peer.PathTo(server), Token);
        return (await open, socket);
    }

    public static async Task<SslStream> ConnectTlsAsync(
        Stream stream,
        X509Certificate2? certificate,
        SslProtocols protocols = SslProtocols.Tls12 | SslProtocols.Tls13
    )
    {
        var tls = new SslStream(stream);
        await tls.AuthenticateAsClientAsync(
            new SslClientAuthenticationOptions
            {
                TargetHost = "",
                ClientCertificateContext = certificate is null
                    ? null
                    : SslStreamCertificateContext.Create(certificate, null, offline: true),
                RemoteCertificateValidationCallback = static (_, _, _, _) => true,
                EnabledSslProtocols = protocols,
            },
            Token
        );
        return tls;
    }

    public static Task SendAsync(WebSocket socket, string text) =>
        socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, Token);

    public static async Task<string> ReceiveAsync(WebSocket socket)
    {
        var buffer = new byte[4096];
        using var message = new MemoryStream();
        WebSocketReceiveResult received;
        do
        {
            received = await socket.ReceiveAsync(buffer, Token);
            Assert.Equal(WebSocketMessageType.Text, received.MessageType);
            message.Write(buffer, 0, received.Count);
        } while (!received.EndOfMessage);
        return Encoding.UTF8.GetString(message.ToArray());
    }

    public static string EventFrame(NostrEvent value) =>
        Encoding.UTF8.GetString(RelayFrame.Publish(value));

    public static Task EndsAsync(LinkStack link) =>
        link.Completion.WaitAsync(TimeSpan.FromSeconds(10), Token);

    public static NostrEvent Wrap(KeyEntry to, string text) =>
        TestKeys.Wrap(to, text, ManualTime.Start);
}
