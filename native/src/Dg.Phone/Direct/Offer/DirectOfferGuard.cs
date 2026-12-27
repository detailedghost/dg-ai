using Dg.Phone.Nostr;
using Dg.Phone.Receive;

namespace Dg.Phone.Direct.Offer;

public enum DirectVerdict
{
    Accepted,
    WrongWrapKind,
    NotContact,
    OutsideSkew,
    ReplayedRumor,
    BadBody,
    UnknownVersion,
    ReplayedSid,
    Expired,
    ExpiresTooLate,
}

public sealed class DirectOfferGuard(IDirectOffers offers)
{
    public const long SkewSeconds = 5 * 60;

    /// <summary>An offer lives one window and a close names one more. The rest is for a burst of offers.</summary>
    public const long MaxLifeSeconds = 2 * SkewSeconds + 60;
    public const long ReplaySeconds = 60 * 60;
    public const int ReplayLimit = 256;
    public const int ContactLimit = 64;

    private readonly Lock _lock = new();
    private readonly Dictionary<string, Replays> _byContact = new(StringComparer.Ordinal);
    private readonly Queue<string> _order = new();

    private sealed record Replays(ReplayGuard Rumors, ReplayGuard Sids);

    public DirectVerdict Admit(DirectRumor rumor, long now)
    {
        ArgumentNullException.ThrowIfNull(rumor);
        if (rumor.WrapKind != NostrKinds.GiftWrap)
            return DirectVerdict.WrongWrapKind;
        if (!rumor.FromContact)
            return DirectVerdict.NotContact;
        if (rumor.CreatedAt < now - SkewSeconds || rumor.CreatedAt > now + SkewSeconds)
            return DirectVerdict.OutsideSkew;
        var parsed = DirectBodyCodec.Parse(BodyOf(rumor.Tags));
        if (parsed.Status == DirectParseStatus.UnknownVersion)
            return DirectVerdict.UnknownVersion;
        if (parsed.Body is not { } body)
            return DirectVerdict.BadBody;
        var sidKey = $"{DirectBodyCodec.OpName(body.Op)}:{body.Sid}";
        if (body.Exp <= now)
            return DirectVerdict.Expired;
        if (body.Exp > rumor.CreatedAt + MaxLifeSeconds)
            return DirectVerdict.ExpiresTooLate;
        lock (_lock)
        {
            var replays = ReplaysOf(rumor.From);
            if (replays.Rumors.Has(rumor.Id, now))
                return DirectVerdict.ReplayedRumor;
            if (replays.Sids.Has(sidKey, now))
                return DirectVerdict.ReplayedSid;
            replays.Rumors.Add(rumor.Id, now);
            replays.Sids.Add(sidKey, now);
        }
        offers.Offered(new DirectOffer(rumor.From, rumor.KeyId, rumor.WrapId, rumor.CreatedAt, body));
        return DirectVerdict.Accepted;
    }

    private Replays ReplaysOf(string from)
    {
        if (_byContact.TryGetValue(from, out var held))
            return held;
        if (_byContact.Count >= ContactLimit)
            _byContact.Remove(_order.Dequeue());
        held = new Replays(new ReplayGuard(ReplaySeconds, ReplayLimit), new ReplayGuard(ReplaySeconds, ReplayLimit));
        _byContact[from] = held;
        _order.Enqueue(from);
        return held;
    }

    private static string? BodyOf(IReadOnlyList<IReadOnlyList<string>> tags)
    {
        string? found = null;
        foreach (var tag in tags)
        {
            if (tag.Count == 0 || tag[0] != NostrTags.Direct)
                continue;
            if (found is not null || tag.Count < 2)
                return null;
            found = tag[1];
        }
        return found;
    }
}
