using Dg.Phone.Direct.Offer;

namespace Dg.Phone.Direct.Link;

internal sealed record OfferTerms(string Sid, long Exp);

internal sealed record PeerTerms(string Fp, IReadOnlyList<DirectCandidate> Candidates);

internal abstract record ALinkInput;

internal sealed record OfferDue(OfferTerms Terms, bool HasRoom) : ALinkInput;

/// <param name="Replacement">Set when this side has the lower key, so its own offer wins a crossing.</param>
internal sealed record PeerOffered(
    OfferTerms Terms,
    PeerTerms Peer,
    bool IsLower,
    OfferTerms? Replacement,
    bool HasRoom
) : ALinkInput;

internal sealed record PeerAnswered(string Sid, PeerTerms Peer, bool HasRoom) : ALinkInput;

/// <param name="OffersUntil">The last expiry of the offers that the peer sent before this close.</param>
/// <param name="IsEarlier">The peer closed before this side opted in or started, so a relay replays the close.</param>
internal sealed record PeerClosed(string Sid, long OffersUntil, bool IsEarlier = false) : ALinkInput;

internal sealed record LinkOpened(string Sid) : ALinkInput;

internal sealed record LinkEnded(string Sid) : ALinkInput;

/// <param name="IsUnanswered">The offer went out and its whole life passed. False when it ended early or was not sent.</param>
internal sealed record OfferExpired(string Sid, bool IsUnanswered = false) : ALinkInput;

internal sealed record ConnectFailed(string Sid) : ALinkInput;

internal sealed record OptedOut : ALinkInput;
