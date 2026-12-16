using System.Text;
using Dg.Core.Json;
using Dg.Core.Process;
using Dg.Daemon.State;

namespace Dg.Daemon.Sockets;

public sealed record PendingRecv(long RecvId, long SocketId, string SessionId, bool Block, double TimeoutMs, bool Parked = false);

public sealed record ManifestBroadcast(long Seq, string SessionId, JsValue Commands, JsValue? Subagents)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Seq = ").Append(Seq).Append(", SessionId = ").Append(SessionId);
        return true;
    }
}

public abstract record ACliCursor;

public sealed record RecvCursor(long RecvId) : ACliCursor;

public sealed record AckCursor(string SessionId, string ClaimId) : ACliCursor;

public sealed record PublishCursor(long SocketId, string SessionId, JsValue Commands, JsValue? Subagents) : ACliCursor
{
    protected override bool PrintMembers(StringBuilder builder)
    {
        builder.Append("SocketId = ").Append(SocketId).Append(", SessionId = ").Append(SessionId);
        return true;
    }
}

public sealed record RecvClaim(long RecvId) : IDaemonMessage;

/// <summary>A cli-send that passed its checks; its facts carry the random block for the new row id.</summary>
public sealed record CliSendAccepted(string SessionId, string Body, string? Recipient, string? SenderIdentity) : IDaemonMessage;

public sealed record LookupExecutables(IReadOnlyList<string?> Executables) : IDaemonEffect;

public sealed record ExecutablesLookedUp(IReadOnlyList<ExecutableLookupResult> Results) : IDaemonMessage;
