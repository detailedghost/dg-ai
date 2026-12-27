namespace Dg.Phone.Direct.Link;

internal abstract record ALinkEffect;

internal sealed record SendOffer(OfferTerms Terms) : ALinkEffect;

internal sealed record SendAnswer(OfferTerms Terms, PeerTerms Peer) : ALinkEffect;

internal sealed record SendClose(string Sid) : ALinkEffect;

internal sealed record ConnectPeer(PeerTerms Peer) : ALinkEffect;

internal sealed record DropSockets : ALinkEffect;

/// <summary>The peer closed the link, so only a new offer of the peer opens it again.</summary>
internal sealed record StopRetries : ALinkEffect;

internal sealed record RaiseChange(LinkPhase Phase) : ALinkEffect;

internal readonly record struct LinkStep(
    DirectLinkState State,
    IReadOnlyList<ALinkEffect> Effects
);
