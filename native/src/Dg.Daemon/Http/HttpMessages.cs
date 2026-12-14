using Dg.Daemon.Host;
using Dg.Daemon.State;

namespace Dg.Daemon.Http;

public sealed record HttpRequestReceived(long RequestId, DaemonRequest Head) : IDaemonMessage;

public sealed record HttpClientAborted(long RequestId) : IDaemonMessage;

public sealed record UpgradePinned(long RequestId, bool CanUpgrade) : IDaemonMessage;

public sealed record HttpBodyRead(long RequestId, ReadOnlyMemory<byte> Body, bool TooLarge) : IDaemonMessage
{
    public static HttpBodyRead Bytes(long requestId, ReadOnlyMemory<byte> body) => new(requestId, body, false);

    public static HttpBodyRead Over(long requestId) => new(requestId, ReadOnlyMemory<byte>.Empty, true);
}

public sealed record Respond(long RequestId, DaemonResponse Response) : IDaemonEffect;

public sealed record ReadBody(long RequestId, long Cap, int Headroom = 0) : IDaemonEffect;
