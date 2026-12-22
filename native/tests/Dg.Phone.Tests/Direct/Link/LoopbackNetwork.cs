using System.Net;
using System.Net.Sockets;
using Dg.Phone.Direct.Link;

namespace Dg.Phone.Tests.Direct.Link;

/// <summary>Advertises LAN addresses, but binds and dials loopback only.</summary>
internal sealed class LoopbackNetwork(params string[] addresses) : ILinkNetwork
{
    private readonly Lock _gate = new();
    private readonly List<IPAddress> _addresses = [.. addresses.Select(IPAddress.Parse)];
    private int _open;
    private int _listens;
    private int _dials;

    public int Open => Volatile.Read(ref _open);

    public int Listens => Volatile.Read(ref _listens);

    public int Dials => Volatile.Read(ref _dials);

    public bool RefusesDials { get; set; }

    public bool IsBroken { get; set; }

    public IReadOnlyList<IPAddress> Addresses()
    {
        if (IsBroken)
            throw new InvalidOperationException("no interfaces");
        lock (_gate)
            return [.. _addresses];
    }

    public ILinkPort Listen(IPAddress address)
    {
        Interlocked.Increment(ref _listens);
        Interlocked.Increment(ref _open);
        return new CountedPort(this, SocketPort.Bind(IPAddress.Loopback, address));
    }

    public ValueTask<Stream> ConnectAsync(IPEndPoint endpoint, CancellationToken cancellationToken)
    {
        Interlocked.Increment(ref _dials);
        if (RefusesDials)
            throw new SocketException((int)SocketError.ConnectionRefused);
        return SocketPort.DialAsync(Local(endpoint), cancellationToken);
    }

    public static IPEndPoint Local(IPEndPoint endpoint) => new(IPAddress.Loopback, endpoint.Port);

    private sealed class CountedPort(LoopbackNetwork owner, ILinkPort inner) : ILinkPort
    {
        private int _closed;

        public IPEndPoint Endpoint => inner.Endpoint;

        public ValueTask<Stream> AcceptAsync(CancellationToken cancellationToken) =>
            inner.AcceptAsync(cancellationToken);

        public void Dispose()
        {
            inner.Dispose();
            if (Interlocked.Exchange(ref _closed, 1) == 0)
                Interlocked.Decrement(ref owner._open);
        }
    }
}
