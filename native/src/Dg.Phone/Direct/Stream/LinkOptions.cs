using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Direct;

internal sealed record LinkOptions
{
    public required LinkIdentity Identity { get; init; }
    public required LinkCertificate Certificate { get; init; }
    public required IInboxPipeline Pipeline { get; init; }
    public required Func<IReadOnlyList<KeyEntry>> Keys { get; init; }
    public required TimeProvider Time { get; init; }
    public LinkSeen Seen { get; init; } = new();
}
