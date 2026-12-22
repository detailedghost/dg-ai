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
}

public sealed class DirectOfferGuard(IDirectOffers offers)
{
    public const long SkewSeconds = 5 * 60;
    public const long ReplaySeconds = 60 * 60;
    public const int ReplayLimit = 256;

    private readonly Lock _lock = new();
    private readonly ReplayGuard _rumors = new(ReplaySeconds, ReplayLimit);
    private readonly ReplayGuard _sids = new(ReplaySeconds, ReplayLimit);

    public DirectVerdict Admit(DirectRumor rumor, long now)
    {
        ArgumentNullException.ThrowIfNull(rumor);
        if (rumor.WrapKind != NostrKinds.GiftWrap)
            return DirectVerdict.WrongWrapKind;
        if (!rumor.FromContact)
            return DirectVerdict.NotContact;
        if (Math.Abs(now - rumor.CreatedAt) > SkewSeconds)
            return DirectVerdict.OutsideSkew;
        var parsed = DirectBodyCodec.Parse(BodyOf(rumor.Tags));
        if (parsed.Status == DirectParseStatus.UnknownVersion)
            return DirectVerdict.UnknownVersion;
        if (parsed.Body is not { } body)
            return DirectVerdict.BadBody;
        var sidKey = $"{rumor.From}:{DirectBodyCodec.OpName(body.Op)}:{body.Sid}";
        lock (_lock)
        {
            if (_rumors.Has(rumor.Id, now))
                return DirectVerdict.ReplayedRumor;
            if (_sids.Has(sidKey, now))
                return DirectVerdict.ReplayedSid;
            _rumors.Add(rumor.Id, now);
            _sids.Add(sidKey, now);
        }
        if (body.Exp <= now)
            return DirectVerdict.Expired;
        offers.Offered(new DirectOffer(rumor.From, rumor.KeyId, rumor.WrapId, body));
        return DirectVerdict.Accepted;
    }

    private static string? BodyOf(IReadOnlyList<IReadOnlyList<string>> tags)
    {
        string? found = null;
        foreach (var tag in tags)
        {
            if (tag.Count < 2 || tag[0] != NostrTags.Direct)
                continue;
            if (found is not null)
                return null;
            found = tag[1];
        }
        return found;
    }
}
