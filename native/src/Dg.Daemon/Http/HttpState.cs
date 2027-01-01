using System.Collections.ObjectModel;
using Dg.Daemon.Host;

namespace Dg.Daemon.Http;

public sealed record PendingStart(string Cwd, string Role, string? Workset, string AgentIdentity, bool WaitForExtension = false)
{
    public string? SessionId { get; init; }
}

public sealed record PendingRequest(long RequestId, string Route, long Cap, DaemonRequest Head)
{
    public PendingStart? Start { get; init; }

    public string? CredentialPrefix { get; init; }
}

public sealed record PendingCliUpgrade(long RequestId, string SessionId, bool CanUpgrade);

public sealed record HttpState
{
    public static HttpState Empty { get; } = new();

    public IReadOnlyDictionary<long, PendingRequest> Pending { get; init; } =
        new ReadOnlyDictionary<long, PendingRequest>(new Dictionary<long, PendingRequest>());

    public IReadOnlyDictionary<long, PendingCliUpgrade> CliUpgrades { get; init; } =
        new ReadOnlyDictionary<long, PendingCliUpgrade>(new Dictionary<long, PendingCliUpgrade>());

    public PageCodes<string> Codes { get; init; } = PageCodes.Empty;

    public PageCodes<string> SettingsCodes { get; init; } = PageCodes.Empty;

    public PageCodes<string> SettingsTokens { get; init; } = PageCodes.Empty;

    public AttachLimiter AttachLimiter { get; init; } = AttachLimiter.Empty;

    public AttachLimiter ExchangeLimiter { get; init; } = AttachLimiter.Empty;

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

    public PendingRequest? FindStart(string sessionId)
    {
        foreach (var pending in Pending.Values)
        {
            if (pending.Start?.SessionId == sessionId)
                return pending;
        }
        return null;
    }

    public HttpState WithCliUpgrade(PendingCliUpgrade upgrade)
    {
        var next = new Dictionary<long, PendingCliUpgrade>(CliUpgrades) { [upgrade.RequestId] = upgrade };
        return this with { CliUpgrades = new ReadOnlyDictionary<long, PendingCliUpgrade>(next) };
    }

    public (HttpState State, PendingCliUpgrade? Found) TakeCliUpgrade(string sessionId)
    {
        foreach (var upgrade in CliUpgrades.Values)
        {
            if (upgrade.SessionId != sessionId)
                continue;
            var next = new Dictionary<long, PendingCliUpgrade>(CliUpgrades);
            next.Remove(upgrade.RequestId);
            return (this with { CliUpgrades = new ReadOnlyDictionary<long, PendingCliUpgrade>(next) }, upgrade);
        }
        return (this, null);
    }

    public bool HasCliUpgrade(string sessionId)
    {
        foreach (var upgrade in CliUpgrades.Values)
        {
            if (upgrade.SessionId == sessionId)
                return true;
        }
        return false;
    }
}
