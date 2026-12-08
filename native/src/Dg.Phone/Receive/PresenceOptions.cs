using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public sealed record PresenceOptions
{
    public required PhoneDb Db { get; init; }

    public required IRelayPool Pool { get; init; }

    public required TimeProvider Time { get; init; }

    public required Func<IReadOnlyList<KeyEntry>> Keys { get; init; }

    public required long ConfirmMs { get; init; }

    public required Action<string> OnOnline { get; init; }
}
