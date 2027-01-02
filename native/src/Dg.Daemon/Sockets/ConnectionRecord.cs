using System.Text;
using Dg.Core.Credentials;

namespace Dg.Daemon.Sockets;

public enum SocketKind
{
    Ws,
    Cli,
}

public readonly record struct Capability(string SessionId, Secret Token);

public sealed record ConnectionRecord
{
    public required long SocketId { get; init; }

    public required SocketKind Kind { get; init; }

    public string? Origin { get; init; }

    public bool LocalPage { get; init; }

    public bool PageHidden { get; init; }

    /// <summary>The session whose notice this CLI shows now.</summary>
    public string? NoticeClaim { get; init; }

    public IReadOnlyList<Capability> Capabilities { get; init; } = [];

    public string? ExtensionVersion { get; init; }

    public IReadOnlyList<string>? PwExtVerbs { get; init; }

    public string? PhiSitesSent { get; init; }

    public int InvalidFrames { get; init; }

    public bool HasCapability(string sessionId) => Find(sessionId) is not null;

    public Secret? Find(string sessionId)
    {
        foreach (var capability in Capabilities)
        {
            if (string.Equals(capability.SessionId, sessionId, StringComparison.Ordinal))
                return capability.Token;
        }
        return null;
    }

    public ConnectionRecord WithCapability(string sessionId, Secret token)
    {
        var next = new List<Capability>(Capabilities.Count + 1);
        var replaced = false;
        foreach (var capability in Capabilities)
        {
            if (string.Equals(capability.SessionId, sessionId, StringComparison.Ordinal))
            {
                next.Add(new Capability(sessionId, token));
                replaced = true;
            }
            else
                next.Add(capability);
        }
        if (!replaced)
            next.Add(new Capability(sessionId, token));
        return this with { Capabilities = next };
    }

    public ConnectionRecord WithoutCapability(string sessionId)
    {
        if (!HasCapability(sessionId))
            return this;
        var next = new List<Capability>(Capabilities.Count);
        foreach (var capability in Capabilities)
        {
            if (!string.Equals(capability.SessionId, sessionId, StringComparison.Ordinal))
                next.Add(capability);
        }
        return this with { Capabilities = next };
    }

    private bool PrintMembers(StringBuilder builder)
    {
        builder
            .Append("SocketId = ")
            .Append(SocketId)
            .Append(", Kind = ")
            .Append(Kind)
            .Append(", Origin = ")
            .Append(Origin)
            .Append(", LocalPage = ")
            .Append(LocalPage)
            .Append(", Capabilities = ")
            .Append(Capabilities.Count)
            .Append(", InvalidFrames = ")
            .Append(InvalidFrames);
        return true;
    }
}
