using System.Text;
using Dg.Core.Json;
using Dg.Daemon.State;

namespace Dg.Daemon.Store;

public sealed record InsertAgentMessage(string SenderSessionId, string SenderIdentity, string RecipientIdentity, string Id, string Body, DateTimeOffset At)
    : IStoreEffect;

public sealed record ClaimNextAgentMessage(string Identity, string SessionId, DateTimeOffset At) : IStoreEffect;

public sealed record AckAgentMessage(string Identity, string ClaimId, DateTimeOffset At) : IStoreEffect;

public sealed record PruneAgentMessages(DateTimeOffset At) : IStoreEffect;

public sealed record SaveCommandManifest(string SessionId, JsValue Commands, IReadOnlyList<string> Subagents, DateTimeOffset At) : IStoreEffect
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("SessionId = ").Append(SessionId).Append(", Subagents = ").Append(Subagents.Count);
        return true;
    }
}

public sealed record ReadCommandManifest(string SessionId) : IStoreEffect;

public sealed record ReadSubagentNames(string SessionId, string MessageId, string Body, DateTimeOffset At) : IStoreEffect;

public sealed record ClaimedAgentMessage(string ClaimId, long Seq, string Id, string From, string To, string Body, string CreatedAt);

public sealed record AgentMessageInserted(string RecipientIdentity, long Seq) : IDaemonMessage;

public sealed record AgentMessageClaimed(string Identity, ClaimedAgentMessage? Message) : IDaemonMessage;

public sealed record AgentMessageAckResult(string Identity, bool Acked) : IDaemonMessage;

public sealed record CommandManifestRead(string SessionId, JsValue? Commands, IReadOnlyList<string>? Subagents) : IDaemonMessage;

public sealed record SubagentNamesRead(ReadSubagentNames Read, IReadOnlyList<string>? Names) : IDaemonMessage;

/// <summary>Raised in the insert turn after a row lands in messages or agent_messages, so a parked cli-recv can claim it.</summary>
public sealed record MessageStored : IDaemonMessage;
