using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Direct.Link;

/// <summary>The relay path of the inbox. It shares the handled wraps with the links.</summary>
internal sealed class RelaySeenPipeline(IInboxPipeline inner, DirectLinks links) : IInboxPipeline
{
    public ICatchUpSession BeginCatchUp() => new Session(inner.BeginCatchUp(), links);

    public LiveVerdict AdmitLive(NostrEvent wrap, IReadOnlyList<KeyEntry> keys, long now) =>
        links.Seen is { } seen
            ? seen.AdmitRelayed(wrap.Id!, () => inner.AdmitLive(wrap, keys, now))
            : inner.AdmitLive(wrap, keys, now);

    private sealed class Session(ICatchUpSession inner, DirectLinks links) : ICatchUpSession
    {
        public IReadOnlyList<string> Apply(
            IReadOnlyList<OpenedWrap> batch,
            IReadOnlyList<KeyEntry> keys,
            long startedAt
        )
        {
            if (links.Seen is not { } seen)
                return inner.Apply(batch, keys, startedAt);
            List<OpenedWrap> rest = [];
            List<string> handled = [];
            foreach (var item in batch)
            {
                if (item.Wrap.Id is { } id && seen.IsAdmitted(id))
                    handled.Add(id);
                else
                    rest.Add(item);
            }
            foreach (var id in inner.Apply(rest, keys, startedAt))
            {
                seen.AddAdmitted(id);
                handled.Add(id);
            }
            return handled;
        }
    }
}
