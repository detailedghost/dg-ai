using System.Text;
using Dg.Daemon.Relay;

namespace Dg.Daemon.Sockets;

public enum PendingKind
{
    Ack,
    History,
}

public sealed record PendingOp(long SocketId, PendingKind Kind, string SessionId, string? MessageId);

public sealed record PendingCreate(
    long CreateId,
    long SocketId,
    string RequesterSessionId,
    string AgentIdentity,
    string? Workset,
    string Role,
    string? SessionId
);

/// <summary>A frame whose touch save is in flight; a failed save rolls the relay back to <c>RelayBefore</c>.</summary>
public sealed record QuestionNotice(string SessionId, long? Holder)
{
    public bool IsOf(string sessionId) => string.Equals(SessionId, sessionId, StringComparison.Ordinal);
}

public sealed record FrameTouch(long SocketId, string SessionId, bool Failed = false)
{
    public RelayState? RelayBefore { get; init; }

    public RelayState? RelayAfter { get; init; }
}

/// <summary>A /start answer held until the extension connects to the new session, or the wait runs out.</summary>
public sealed record PendingLink(long RequestId, string SessionId);

public readonly record struct GoneNote(string SessionId, long Seq);

public sealed record SocketsState
{
    public static SocketsState Empty { get; } = new();

    public IReadOnlyList<ConnectionRecord> Connections { get; init; } = [];

    public IReadOnlyList<PendingOp> Pending { get; init; } = [];

    public IReadOnlyList<PendingCreate> Creates { get; init; } = [];

    public IReadOnlyList<long> Awaited { get; init; } = [];

    public IReadOnlyList<PendingLink> Links { get; init; } = [];

    public IReadOnlyList<GoneNote> Gone { get; init; } = [];

    /// <summary>The notice of the current question of each session.</summary>
    public IReadOnlyList<QuestionNotice> Noticed { get; init; } = [];

    public long NextKey { get; init; }

    public FrameTouch? Touch { get; init; }

    public IReadOnlyList<PendingRecv> Recvs { get; init; } = [];

    public IReadOnlyList<ManifestBroadcast> Broadcasts { get; init; } = [];

    public ACliCursor? Cursor { get; init; }

    public bool NeedsNotice(string sessionId)
    {
        if (Noticed.Any(held => held.IsOf(sessionId)))
            return false;
        foreach (var connection in Connections)
        {
            if (connection is { LocalPage: true, PageHidden: false } && connection.HasCapability(sessionId))
                return false;
        }
        return true;
    }

    public SocketsState WithoutNoticed(string sessionId) =>
        Noticed.Any(held => held.IsOf(sessionId)) ? this with { Noticed = [.. Noticed.Where(held => !held.IsOf(sessionId))] } : this;

    public SocketsState WithNoticeShown(string sessionId, long holder)
    {
        var claim = new QuestionNotice(sessionId, holder);
        return Noticed.Contains(claim) ? this with { Noticed = [.. Noticed.Select(held => held == claim ? held with { Holder = null } : held)] } : this;
    }

    /// <summary>Drops the claims of a closed connection that showed no notice.</summary>
    public SocketsState WithoutClaimsOf(long holder) =>
        Noticed.Any(held => held.Holder == holder) ? this with { Noticed = [.. Noticed.Where(held => held.Holder != holder)] } : this;

    public PendingRecv? FindRecv(long recvId)
    {
        foreach (var recv in Recvs)
        {
            if (recv.RecvId == recvId)
                return recv;
        }
        return null;
    }

    public SocketsState WithRecv(PendingRecv recv)
    {
        var next = new List<PendingRecv>(Recvs.Count + 1);
        var replaced = false;
        foreach (var held in Recvs)
        {
            if (held.RecvId == recv.RecvId)
            {
                next.Add(recv);
                replaced = true;
            }
            else
                next.Add(held);
        }
        if (!replaced)
            next.Add(recv);
        return this with { Recvs = next };
    }

    public SocketsState WithoutRecv(long recvId)
    {
        var next = new List<PendingRecv>(Recvs.Count);
        foreach (var held in Recvs)
        {
            if (held.RecvId != recvId)
                next.Add(held);
        }
        return this with { Recvs = next };
    }

    public (SocketsState State, ManifestBroadcast? Found) TakeBroadcast(long seq)
    {
        var next = new List<ManifestBroadcast>(Broadcasts.Count);
        ManifestBroadcast? found = null;
        foreach (var broadcast in Broadcasts)
        {
            if (broadcast.Seq == seq)
                found = broadcast;
            else
                next.Add(broadcast);
        }
        return found is null ? (this, null) : (this with { Broadcasts = next }, found);
    }

    public int OpenCount => Connections.Count;

    public ConnectionRecord? Get(long socketId)
    {
        foreach (var connection in Connections)
        {
            if (connection.SocketId == socketId)
                return connection;
        }
        return null;
    }

    public SocketsState Put(ConnectionRecord record)
    {
        var next = new List<ConnectionRecord>(Connections.Count + 1);
        var replaced = false;
        foreach (var connection in Connections)
        {
            if (connection.SocketId == record.SocketId)
            {
                next.Add(record);
                replaced = true;
            }
            else
                next.Add(connection);
        }
        if (!replaced)
            next.Add(record);
        return this with { Connections = next };
    }

    public SocketsState Remove(long socketId)
    {
        var next = new List<ConnectionRecord>(Connections.Count);
        foreach (var connection in Connections)
        {
            if (connection.SocketId != socketId)
                next.Add(connection);
        }
        return this with { Connections = next };
    }

    public SocketsState WithCreate(PendingCreate create) => this with { Creates = [.. Creates, create], NextKey = NextKey + 1 };

    public SocketsState WithPending(PendingOp op) => this with { Pending = [.. Pending, op] };

    public (SocketsState State, PendingOp? Found) TakePending(PendingKind kind, string sessionId, string? messageId = null)
    {
        for (var i = 0; i < Pending.Count; i++)
        {
            var op = Pending[i];
            if (op.Kind != kind || !string.Equals(op.SessionId, sessionId, StringComparison.Ordinal))
                continue;
            if (messageId is not null && !string.Equals(op.MessageId, messageId, StringComparison.Ordinal))
                continue;
            var rest = new List<PendingOp>(Pending.Count - 1);
            for (var j = 0; j < Pending.Count; j++)
            {
                if (j != i)
                    rest.Add(Pending[j]);
            }
            return (this with { Pending = rest }, op);
        }
        return (this, null);
    }

    public SocketsState WithoutPendingOf(long socketId)
    {
        var pending = new List<PendingOp>(Pending.Count);
        foreach (var op in Pending)
        {
            if (op.SocketId != socketId)
                pending.Add(op);
        }
        var creates = new List<PendingCreate>(Creates.Count);
        foreach (var create in Creates)
        {
            if (create.SocketId != socketId)
                creates.Add(create);
        }
        return this with { Pending = pending, Creates = creates };
    }

    public PendingCreate? FindCreate(long createId)
    {
        foreach (var create in Creates)
        {
            if (create.CreateId == createId)
                return create;
        }
        return null;
    }

    public PendingCreate? FindCreateOf(string sessionId)
    {
        foreach (var create in Creates)
        {
            if (string.Equals(create.SessionId, sessionId, StringComparison.Ordinal))
                return create;
        }
        return null;
    }

    public SocketsState ReplaceCreate(PendingCreate create)
    {
        var next = new List<PendingCreate>(Creates.Count);
        foreach (var existing in Creates)
            next.Add(existing.CreateId == create.CreateId ? create : existing);
        return this with { Creates = next };
    }

    public SocketsState WithoutCreate(long createId)
    {
        var next = new List<PendingCreate>(Creates.Count);
        foreach (var create in Creates)
        {
            if (create.CreateId != createId)
                next.Add(create);
        }
        return this with { Creates = next };
    }

    public SocketsState WithLink(PendingLink link) => this with { Links = [.. Links, link] };

    public (SocketsState State, IReadOnlyList<PendingLink> Taken) TakeLinks(Func<PendingLink, bool> match)
    {
        List<PendingLink> kept = [];
        List<PendingLink> taken = [];
        foreach (var link in Links)
            (match(link) ? taken : kept).Add(link);
        return taken.Count == 0 ? (this, taken) : (this with { Links = kept }, taken);
    }

    public SocketsState WithGone(string sessionId, long seq) =>
        this with { Gone = [.. Gone, new GoneNote(sessionId, seq)] };

    public (SocketsState State, string? SessionId) TakeGone(long seq)
    {
        var next = new List<GoneNote>(Gone.Count);
        string? found = null;
        foreach (var note in Gone)
        {
            if (note.Seq == seq)
                found = note.SessionId;
            else
                next.Add(note);
        }
        return found is null ? (this, null) : (this with { Gone = next }, found);
    }

    public SocketsState WithoutAwaited(long key)
    {
        var next = new List<long>(Awaited.Count);
        foreach (var held in Awaited)
        {
            if (held != key)
                next.Add(held);
        }
        return this with { Awaited = next };
    }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("OpenCount = ").Append(OpenCount).Append(", Pending = ").Append(Pending.Count).Append(", Recvs = ").Append(Recvs.Count);
        return true;
    }
}
