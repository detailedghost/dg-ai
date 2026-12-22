using System.Net;

namespace Dg.Phone.Direct.Link;

internal interface ILinkNetwork
{
    IReadOnlyList<IPAddress> Addresses();

    ILinkPort Listen(IPAddress address);

    ValueTask<Stream> ConnectAsync(IPEndPoint endpoint, CancellationToken cancellationToken);
}

internal interface ILinkPort : IDisposable
{
    IPEndPoint Endpoint { get; }

    ValueTask<Stream> AcceptAsync(CancellationToken cancellationToken);
}
