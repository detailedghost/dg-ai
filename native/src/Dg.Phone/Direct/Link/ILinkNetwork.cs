using System.Net;

namespace Dg.Phone.Direct.Link;

internal interface ILinkNetwork
{
    IReadOnlyList<IPAddress> Addresses();

    /// <summary>True for each address of this machine, offered or not.</summary>
    bool IsOwn(IPAddress address);

    ILinkPort Listen(IPAddress address);

    ValueTask<Stream> ConnectAsync(IPEndPoint endpoint, CancellationToken cancellationToken);
}

internal interface ILinkPort : IDisposable
{
    IPEndPoint Endpoint { get; }

    ValueTask<LinkSocket> AcceptAsync(CancellationToken cancellationToken);
}

internal readonly record struct LinkSocket(Stream Stream, IPAddress Remote);
