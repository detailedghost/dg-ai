using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using Dg.Phone.Direct.Link;

namespace Dg.Phone.Tests.Direct.Link;

/// <summary>Dials loopback and records the LAN address that the acceptor must see.</summary>
internal static class LoopbackDial
{
    public const string Unknown = "10.77.0.250";

    private static readonly ConcurrentDictionary<int, IPAddress> Sources = new();

    public static async ValueTask<Stream> DialAsync(
        IPAddress source,
        int port,
        CancellationToken cancellationToken
    )
    {
        var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        try
        {
            socket.Bind(new IPEndPoint(IPAddress.Loopback, 0));
            Sources[((IPEndPoint)socket.LocalEndPoint!).Port] = source;
            await socket.ConnectAsync(new IPEndPoint(IPAddress.Loopback, port), cancellationToken);
            return new NetworkStream(socket, ownsSocket: true);
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }

    public static IPAddress SourceOf(int port) =>
        Sources.TryGetValue(port, out var source) ? source : IPAddress.Parse(Unknown);
}

/// <summary>Advertises LAN addresses, but binds and dials loopback only.</summary>
internal sealed class LoopbackNetwork(params string[] addresses) : ILinkNetwork
{
    private readonly Lock _gate = new();
    private readonly List<IPAddress> _addresses = [.. addresses.Select(IPAddress.Parse)];
    private int _open;
    private int _listens;
    private readonly List<IPEndPoint> _dials = [];
    private int _badAccepts;
    private int _acceptCalls;

    public int Open => Volatile.Read(ref _open);

    public int Listens => Volatile.Read(ref _listens);

    public int Dials => DialLog.Count;

    /// <summary>A port asks for its next socket only after the listener has held or closed the one before.</summary>
    public int AcceptCalls => Volatile.Read(ref _acceptCalls);

    public IReadOnlyList<IPEndPoint> DialLog
    {
        get
        {
            lock (_gate)
                return [.. _dials];
        }
    }

    public void FailNextAccept() => Interlocked.Increment(ref _badAccepts);

    public bool IsOwn(IPAddress address)
    {
        lock (_gate)
            return _addresses.Contains(address);
    }

    public bool RefusesDials { get; set; }

    public bool RefusesListens { get; set; }

    public bool FaultsDials { get; set; }

    public void FaultNextDials(int count) => Interlocked.Exchange(ref _faultDials, count);

    private int _faultDials;

    public bool IsBroken { get; set; }

    public Func<IReadOnlyList<IPAddress>>? AddressSource { get; set; }

    public IReadOnlyList<IPAddress> Addresses()
    {
        if (AddressSource is { } source)
            return source();
        if (IsBroken)
            throw new InvalidOperationException("no interfaces");
        lock (_gate)
            return [.. _addresses];
    }

    public ILinkPort Listen(IPAddress address)
    {
        Interlocked.Increment(ref _listens);
        if (RefusesListens)
            throw new SocketException((int)SocketError.AccessDenied);
        Interlocked.Increment(ref _open);
        return new CountedPort(this, SocketPort.Bind(IPAddress.Loopback, address));
    }

    public ValueTask<Stream> ConnectAsync(IPEndPoint endpoint, CancellationToken cancellationToken)
    {
        lock (_gate)
            _dials.Add(endpoint);
        if (FaultsDials || Interlocked.Decrement(ref _faultDials) >= 0)
            throw new IOException("the socket closed after the dial");
        if (RefusesDials)
            throw new SocketException((int)SocketError.ConnectionRefused);
        return LoopbackDial.DialAsync(Addresses()[0], endpoint.Port, cancellationToken);
    }

    private sealed class CountedPort(LoopbackNetwork owner, ILinkPort inner) : ILinkPort
    {
        private int _closed;

        public IPEndPoint Endpoint => inner.Endpoint;

        public async ValueTask<LinkSocket> AcceptAsync(CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref owner._acceptCalls);
            if (Interlocked.Decrement(ref owner._badAccepts) >= 0)
                throw new SocketException((int)SocketError.InvalidArgument);
            Interlocked.Increment(ref owner._badAccepts);
            var (stream, _) = await inner.AcceptAsync(cancellationToken);
            var port = ((IPEndPoint)((NetworkStream)stream).Socket.RemoteEndPoint!).Port;
            return new LinkSocket(stream, LoopbackDial.SourceOf(port));
        }

        public void Dispose()
        {
            inner.Dispose();
            if (Interlocked.Exchange(ref _closed, 1) == 0)
                Interlocked.Decrement(ref owner._open);
        }
    }
}
