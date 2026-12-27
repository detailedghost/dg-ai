using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Direct.Link;

/// <summary>The relay path of the inbox. It shares the handled wraps with the links.</summary>
internal sealed class RelaySeenPipeline(IInboxPipeline inner, LinkSeen seen) : IInboxPipeline
{
    public ICatchUpSession BeginCatchUp() => new Session(inner.BeginCatchUp(), seen);

    public LiveVerdict AdmitLive(NostrEvent wrap, IReadOnlyList<KeyEntry> keys, long now) =>
        seen.AdmitRelayed(wrap.Id!, () => inner.AdmitLive(wrap, keys, now));

    public bool Keeps(NostrEvent wrap, IReadOnlyList<KeyEntry> keys) => inner.Keeps(wrap, keys);

    private sealed class Session(ICatchUpSession inner, LinkSeen seen) : ICatchUpSession
    {
        public CaughtUp Apply(
            IReadOnlyList<OpenedWrap> batch,
            IReadOnlyList<KeyEntry> keys,
            long startedAt
        ) => seen.AdmitCaught(batch, rest => inner.Apply(rest, keys, startedAt));
    }
}
