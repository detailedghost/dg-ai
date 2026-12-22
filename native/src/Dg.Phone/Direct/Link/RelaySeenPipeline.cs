using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Direct.Link;

/// <summary>The relay path of the inbox. It tells the links which wraps a relay already gave.</summary>
internal sealed class RelaySeenPipeline(IInboxPipeline inner, DirectLinks links) : IInboxPipeline
{
    public ICatchUpSession BeginCatchUp() => new Session(inner.BeginCatchUp(), links);

    public LiveVerdict AdmitLive(NostrEvent wrap, IReadOnlyList<KeyEntry> keys, long now)
    {
        var verdict = inner.AdmitLive(wrap, keys, now);
        if (verdict is LiveVerdict.Known or LiveVerdict.Admitted)
            links.NoteRelayed(wrap.Id!);
        return verdict;
    }

    private sealed class Session(ICatchUpSession inner, DirectLinks links) : ICatchUpSession
    {
        public IReadOnlyList<string> Apply(
            IReadOnlyList<OpenedWrap> batch,
            IReadOnlyList<KeyEntry> keys,
            long startedAt
        )
        {
            var stored = inner.Apply(batch, keys, startedAt);
            foreach (var id in stored)
                links.NoteRelayed(id);
            return stored;
        }
    }
}
