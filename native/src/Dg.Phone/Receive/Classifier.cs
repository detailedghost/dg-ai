using Dg.Phone.Crypto;
using Dg.Phone.Direct.Offer;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Receive;

public static class Classifier
{
    public static AClassified Classify(
        NostrEvent wrap,
        IReadOnlyList<KeyEntry> keys,
        Gate gate,
        long now
    )
    {
        ArgumentNullException.ThrowIfNull(wrap);
        ArgumentNullException.ThrowIfNull(keys);
        ArgumentNullException.ThrowIfNull(gate);
        var opened = Nip59.Unwrap(wrap, keys);
        switch (opened.Rejection)
        {
            case UnwrapRejection.None:
                break;
            case UnwrapRejection.NoMatchingKey:
                return Dropped(wrap, DropReason.NotAddressed);
            case UnwrapRejection.NotPresenceBeat:
                return Dropped(wrap, DropReason.NotChat);
            default:
                return Dropped(wrap, DropReason.CouldNotOpen);
        }
        var key = opened.Key!;
        var rumor = opened.Rumor!;
        if (rumor.Kind == NostrKinds.DirectOffer)
            return new ClassifiedDirectOffer(DirectOf(wrap, rumor, key, gate));
        if (NostrKinds.IsControl(rumor.Kind))
            return new ClassifiedControl(ControlOf(wrap, rumor, key));
        if (rumor.Kind is not (NostrKinds.Chat or NostrKinds.FileMessage))
            return Dropped(wrap, DropReason.NotChat);
        if (SelfProbe.Matches(rumor, keys))
            return new ClassifiedProbe();
        var view = ThreadRules.Classify(rumor, PubsOf(keys), gate.Contacts, now, key.Id, key.Pub);
        if (view is { Kind: ThreadKind.Drop })
            return new ClassifiedDropped(
                new Dropped(wrap.Id!, view.Reason ?? DropReason.TooOld, view.PubkeyPrefix)
            );
        if (view is { Kind: ThreadKind.Hold })
            return new ClassifiedHeld(view.ToHeld());
        if (view is { Kind: ThreadKind.Message })
            return new ClassifiedAdmitted(new Admitted(view.ToMessage(view.KeyId ?? key.Id), gate));
        var decided = Admission.Decide(wrap, rumor, key.Id, gate, now);
        return decided.Admitted is { } admitted
            ? new ClassifiedAdmitted(admitted)
            : new ClassifiedDropped(
                new Dropped(wrap.Id!, decided.Drop!.Value, decided.PubkeyPrefix)
            );
    }

    public static ControlRumor ControlOf(NostrEvent wrap, NostrEvent rumor, KeyEntry key) =>
        new(
            EventId.Compute(rumor.Pubkey, rumor.CreatedAt, rumor.Kind, rumor.Tags, rumor.Content),
            wrap.Id!,
            rumor.Kind,
            rumor.Pubkey,
            key.Id,
            rumor.CreatedAt,
            rumor.Tags
        );

    private static DirectRumor DirectOf(
        NostrEvent wrap,
        NostrEvent rumor,
        KeyEntry key,
        Gate gate
    ) =>
        new(
            EventId.Compute(rumor.Pubkey, rumor.CreatedAt, rumor.Kind, rumor.Tags, rumor.Content),
            wrap.Id!,
            wrap.Kind,
            rumor.Pubkey,
            key.Id,
            rumor.CreatedAt,
            gate.Contacts.ContainsKey(rumor.Pubkey),
            rumor.Tags
        );

    public static List<string> PubsOf(IReadOnlyList<KeyEntry> keys)
    {
        List<string> pubs = new(keys.Count);
        foreach (var key in keys)
            pubs.Add(key.Pub);
        return pubs;
    }

    private static ClassifiedDropped Dropped(NostrEvent wrap, DropReason reason) =>
        new(new Dropped(wrap.Id!, reason));
}
