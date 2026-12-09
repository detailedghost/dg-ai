using Dg.Phone.Nostr;
using Dg.Phone.Store;

namespace Dg.Phone.Relay;

public sealed record RelayLoopOptions
{
    public required IRelayPool Pool { get; init; }

    public required IInboxPipeline Pipeline { get; init; }

    public required PhoneDb Db { get; init; }

    public required TimeProvider Time { get; init; }

    public required IReadOnlyList<KeyEntry> Keys { get; init; }

    public required IReadOnlyList<string> Relays { get; init; }

    public LivenessOptions Liveness { get; init; } = new();

    public Action<string>? Log { get; init; }
}
