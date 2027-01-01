using System.Net;
using System.Net.Sockets;

namespace Dg.Phone.Direct.Link;

internal sealed class LanNetwork : ILinkNetwork
{
    public static LanNetwork Instance { get; } = new();

    public IReadOnlyList<IPAddress> Addresses() => LanAddresses.OfThisMachine();

    public bool IsOwn(IPAddress address) => LanAddresses.IsOwn(address);

    public ILinkPort Listen(IPAddress address)
    {
        Demand(address);
        return SocketPort.Bind(address, address);
    }

    public ValueTask<Stream> ConnectAsync(IPEndPoint endpoint, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(endpoint);
        Demand(endpoint.Address);
        return SocketPort.DialAsync(endpoint, cancellationToken);
    }

    private static void Demand(IPAddress address)
    {
        if (!LanAddresses.IsLan(address))
            throw new ArgumentException("not a LAN address", nameof(address));
    }
}

internal sealed class SocketPort : ILinkPort
{
    private readonly Socket _socket;

    private SocketPort(Socket socket, IPEndPoint endpoint)
    {
        _socket = socket;
        Endpoint = endpoint;
    }

    public IPEndPoint Endpoint { get; }

    public static SocketPort Bind(IPAddress address, IPAddress advertised)
    {
        var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp);
        try
        {
            socket.Bind(new IPEndPoint(address, 0));
            socket.Listen(HandshakeGate.Total);
            var port = ((IPEndPoint)socket.LocalEndPoint!).Port;
            return new SocketPort(socket, new IPEndPoint(advertised, port));
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    public static async ValueTask<Stream> DialAsync(
        IPEndPoint endpoint,
        CancellationToken cancellationToken
    )
    {
        var socket = new Socket(endpoint.AddressFamily, SocketType.Stream, ProtocolType.Tcp);
        try
        {
            await socket.ConnectAsync(endpoint, cancellationToken).ConfigureAwait(false);
            return Wrap(socket);
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    public async ValueTask<LinkSocket> AcceptAsync(CancellationToken cancellationToken)
    {
        while (true)
        {
            var socket = await _socket.AcceptAsync(cancellationToken).ConfigureAwait(false);
            if (TryWrap(socket) is { } accepted)
                return accepted;
            socket.Dispose();
        }
    }

    public void Dispose() => _socket.Dispose();

    /// <summary>Null for a socket that the peer already reset. macOS then refuses each socket call.</summary>
    private static LinkSocket? TryWrap(Socket socket)
    {
        try
        {
            return socket.RemoteEndPoint is IPEndPoint remote
                ? new LinkSocket(Wrap(socket), remote.Address)
                : null;
        }
        catch (Exception e)
            when (e is SocketException or IOException or ObjectDisposedException)
        {
            return null;
        }
    }

    private static NetworkStream Wrap(Socket socket)
    {
        socket.NoDelay = true;
        return new NetworkStream(socket, ownsSocket: true);
    }
}
