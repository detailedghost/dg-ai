using Dg.Daemon.State;

namespace Dg.Daemon.Assets;

public enum AssetServeStatus
{
    Ok,
    Unauthorized,
    SessionClosed,
    Unknown,
    Pruned,
    UnsafePath,
    MissingFile,
    TooLarge,
    Corrupt,
}

public sealed record AssetStored(long RequestId, string AssetId) : IDaemonMessage;

public sealed record AssetStoreFailed(long RequestId, bool TooLarge, string ErrorName) : IDaemonMessage;

/// <summary><c>Bytes</c> and <c>Filename</c> are set only for <see cref="AssetServeStatus.Ok"/>.</summary>
public sealed record AssetResolved(long RequestId, AssetServeStatus Status) : IDaemonMessage
{
    public ReadOnlyMemory<byte> Bytes { get; init; }

    public string? Filename { get; init; }
}

public sealed record AssetDeleted(long RequestId, bool Ok) : IDaemonMessage;

public sealed record AssetDirectoryAnswered(long SocketId, string SessionId, string? Value, string? Error) : IDaemonMessage;
