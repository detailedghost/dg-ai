using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

public readonly record struct OpenedWrap(NostrEvent Wrap, NostrEvent Rumor, KeyEntry Key);

public enum LiveVerdict
{
    Known,
    Stranger,
    Admitted,
    Rejected,
}

public interface ICatchUpSession
{
    IReadOnlyList<string> Apply(
        IReadOnlyList<OpenedWrap> batch,
        IReadOnlyList<KeyEntry> keys,
        long startedAt
    );
}

public interface IInboxPipeline
{
    ICatchUpSession BeginCatchUp();

    LiveVerdict AdmitLive(NostrEvent wrap, IReadOnlyList<KeyEntry> keys, long now);
}
