using Dg.Daemon.State;

namespace Dg.Daemon.Http;

public sealed record PinOrigin(string Origin, long SocketId) : IDaemonEffect;

public sealed record PinOriginForUpgrade(long RequestId, string Origin, bool CanUpgrade) : IDaemonEffect;
