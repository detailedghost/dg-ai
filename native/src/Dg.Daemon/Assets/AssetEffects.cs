using Dg.Daemon.State;

namespace Dg.Daemon.Assets;

/// <summary>Seals the body after <c>Headroom</c> in place, writes the header into the headroom, stages the file and inserts the row.</summary>
public sealed record StoreAsset(
    long RequestId,
    string SessionId,
    string AssetId,
    string Filename,
    ReadOnlyMemory<byte> Buffer,
    int Headroom,
    DateTimeOffset At
) : IDaemonEffect;

public sealed record ServeAsset(long RequestId, string SessionId, string AssetId, bool SessionActive) : IDaemonEffect;

public sealed record DeleteAsset(long RequestId, string SessionId, string AssetId, DateTimeOffset At) : IDaemonEffect;

public sealed record PruneSessionAssets(string SessionId, DateTimeOffset At) : IDaemonEffect;

public sealed record SweepStagedAssets(DateTimeOffset At) : IDaemonEffect;

public sealed record ReadAssetDirectory(long SocketId, string SessionId) : IDaemonEffect;

public sealed record SetAssetDirectory(long SocketId, string SessionId, string Value) : IDaemonEffect;
