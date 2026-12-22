using System.Net;
using System.Net.Sockets;

namespace Dg.Phone.Direct.Link;

internal sealed class LanNetwork : ILinkNetwork
{
    public static LanNetwork Instance { get; } = new();

    public IReadOnlyList<IPAddress> Addresses() => LanAddresses.OfThisMachine();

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
            socket.Listen(HandshakeGate.Limit);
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

    public async ValueTask<Stream> AcceptAsync(CancellationToken cancellationToken) =>
        Wrap(await _socket.AcceptAsync(cancellationToken).ConfigureAwait(false));

    public void Dispose() => _socket.Dispose();

    private static NetworkStream Wrap(Socket socket)
    {
        socket.NoDelay = true;
        return new NetworkStream(socket, ownsSocket: true);
    }
}
