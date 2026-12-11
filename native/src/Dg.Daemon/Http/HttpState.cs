using System.Collections.ObjectModel;
using Dg.Daemon.Host;

namespace Dg.Daemon.Http;

public sealed record PendingRequest(long RequestId, string Route, long Cap, DaemonRequest Head);

public sealed record HttpState
{
    public static HttpState Empty { get; } = new();

    public IReadOnlyDictionary<long, PendingRequest> Pending { get; init; } =
        new ReadOnlyDictionary<long, PendingRequest>(new Dictionary<long, PendingRequest>());

    public HttpState With(PendingRequest request)
    {
        var next = new Dictionary<long, PendingRequest>(Pending) { [request.RequestId] = request };
        return this with { Pending = new ReadOnlyDictionary<long, PendingRequest>(next) };
    }

    public HttpState Without(long requestId)
    {
        if (!Pending.ContainsKey(requestId))
            return this;
        var next = new Dictionary<long, PendingRequest>(Pending);
        next.Remove(requestId);
        return this with { Pending = new ReadOnlyDictionary<long, PendingRequest>(next) };
    }
}
