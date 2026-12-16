using Dg.Core.Credentials;

namespace Dg.Daemon.Http;

public sealed record StartRequest(string Cwd, string Role, string? Workset, string AgentIdentity);

public sealed record ChatCodeRequest(string SessionId);

public sealed record ChatExchangeRequest(Secret Code);

public sealed record StartedReply(
    int Port,
    string SessionId,
    Secret Token,
    string AgentIdentity,
    string FriendlyName,
    bool ExtensionLinked
);

public sealed record AttachedSession(int Port, string SessionId, Secret Token, string AgentIdentity, string FriendlyName);

public sealed record AttachedReply(IReadOnlyList<AttachedSession> Sessions);

public sealed record ExchangedReply(int Port, string SessionId, Secret Token, string AgentIdentity, string FriendlyName);

public sealed record CodeReply(Secret Code);

public sealed record ClosedReply(IReadOnlyList<string> Closed);

public sealed record LocalSessionItem(string SessionId, Secret? Token, string Cwd, string AgentIdentity, string FriendlyName);

public sealed record LocalSessionsReply(IReadOnlyList<LocalSessionItem> Sessions);
