using Dg.Core.Credentials;
using Dg.Core.Json;

namespace Dg.Daemon.State;

public readonly record struct PhiSitesRead(IReadOnlyList<string> Sites, bool Unreadable);

public readonly record struct MessageFacts(DateTimeOffset Now)
{
    public string? LastError { get; init; }

    public Secret? OwnerToken { get; init; }

    public string? PinnedOrigin { get; init; }

    public RandomBlock? Random { get; init; }

    /// <summary>config.json as read for this message; null when the message type does not need it.</summary>
    public JsValue? JobsConfig { get; init; }

    public bool JobsConfigUnreadable { get; init; }

    /// <summary>Reads <c>[pw] phi_sites</c> from config.toml when a pw --ext request is prepared; null in a message that carries none.</summary>
    public Func<PhiSitesRead>? PwPhiSites { get; init; }

    public long NowMs => Now.ToUnixTimeMilliseconds();
}
