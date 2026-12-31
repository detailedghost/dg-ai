using Dg.Phone.Keys;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public sealed record RosterOptions
{
    public required PhoneDb Db { get; init; }

    public required TimeProvider Time { get; init; }

    public required IKeySource Keys { get; init; }

    public required Func<IRelayPool> CreatePool { get; init; }

    public IAgentDiscovery? Discovery { get; init; }

    public Func<string, CancellationToken, ValueTask>? EnsureKey { get; init; }

    /// <summary>The keys the listener holds now; a key found here is not loaded again.</summary>
    public Func<IReadOnlyList<KeyEntry>>? HeldKeys { get; init; }

    public string? ConfirmEnv { get; init; }

    public Action<string>? WriteErr { get; init; }

    public Action<string>? Debug { get; init; }
}
