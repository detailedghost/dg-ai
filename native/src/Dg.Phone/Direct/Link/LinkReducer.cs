namespace Dg.Phone.Direct.Link;

/// <summary>The state of the link to one peer machine. It reads no clock and no socket.</summary>
internal static class LinkReducer
{
    public static LinkStep Reduce(DirectLinkState state, ALinkInput input) =>
        input switch
        {
            OfferDue due => OnDue(state, due),
            PeerOffered offer => OnOffer(state, offer),
            PeerAnswered answer when IsOpen(state, LinkPhase.Offered, answer.Sid) => OnAnswer(
                state,
                answer
            ),
            PeerClosed close => OnPeerClosed(state, close),
            LinkOpened opened when IsOpen(state, LinkPhase.Connecting, opened.Sid) => new(
                state with
                {
                    Phase = LinkPhase.Live,
                },
                [new RaiseChange(LinkPhase.Live)]
            ),
            LinkEnded ended when IsOpen(state, LinkPhase.Live, ended.Sid) => new(
                state with
                {
                    Phase = LinkPhase.Reset,
                },
                [new DropSockets(), new RaiseChange(LinkPhase.Reset)]
            ),
            OfferExpired expired when IsOpen(state, LinkPhase.Offered, expired.Sid) => new(
                state with
                {
                    Phase = LinkPhase.NoAnswer,
                },
                [new DropSockets()]
            ),
            ConnectFailed failed when IsOpen(state, LinkPhase.Connecting, failed.Sid) => new(
                state with
                {
                    Phase = LinkPhase.Unreachable,
                },
                [new DropSockets()]
            ),
            OptedOut => OnOptedOut(state),
            _ => Stay(state),
        };

    private static LinkStep OnDue(DirectLinkState state, OfferDue due) =>
        state.HoldsSlot || !due.HasRoom ? Stay(state) : Offer(state, due.Terms);

    private static LinkStep OnOffer(DirectLinkState state, PeerOffered offer)
    {
        if (!offer.HasRoom || offer.Terms.Exp <= state.StaleUntil)
            return Stay(state);
        state = state with { StaleUntil = offer.Terms.Exp - 1 };
        if (state.Phase == LinkPhase.Live)
            return Stay(state);
        if (state.Phase == LinkPhase.Connecting && offer.Terms.Exp <= state.Exp)
            return Stay(state);
        if (IsCrossing(state) && offer.IsLower)
            return offer.Replacement is { } again ? Offer(state, again) : Stay(state);
        return new(
            new DirectLinkState(
                LinkPhase.Connecting,
                offer.Terms.Sid,
                offer.Terms.Exp,
                StaleUntil: state.StaleUntil
            ),
            [.. Release(state), new SendAnswer(offer.Terms, offer.Peer)]
        );
    }

    /// <summary>True when an offer from the peer replaces the own offer, so the caller needs fresh terms.</summary>
    public static bool Replaces(DirectLinkState state, OfferTerms peerTerms, bool isLower, bool hasRoom) =>
        hasRoom
        && isLower
        && peerTerms.Exp > state.StaleUntil
        && state.Phase != LinkPhase.Live
        && !(state.Phase == LinkPhase.Connecting && peerTerms.Exp <= state.Exp)
        && IsCrossing(state);

    private static bool IsCrossing(DirectLinkState state) =>
        state is { OwnOffer: true, Phase: LinkPhase.Offered or LinkPhase.Connecting };

    private static LinkStep OnAnswer(DirectLinkState state, PeerAnswered answer) =>
        answer.HasRoom
            ? new(
                state with
                {
                    Phase = LinkPhase.Connecting,
                },
                [new ConnectPeer(answer.Peer)]
            )
            : Close(state);

    /// <summary>A close of another sid ends no newer link, but it stops the retries and each earlier offer.</summary>
    private static LinkStep OnPeerClosed(DirectLinkState state, PeerClosed close)
    {
        var isLatest = close.OffersUntil > state.StaleUntil;
        state = state with { StaleUntil = Math.Max(state.StaleUntil, close.OffersUntil) };
        var counts = state.Phase switch
        {
            LinkPhase.Connecting or LinkPhase.Live => state.Sid == close.Sid,
            _ => isLatest || state.Sid == close.Sid,
        };
        if (!counts)
            return Stay(state);
        if (state.Phase == LinkPhase.Closed)
            return new(state, [new StopRetries()]);
        return new(
            state with
            {
                Phase = LinkPhase.Closed,
            },
            [.. Release(state), new StopRetries(), new RaiseChange(LinkPhase.Closed)]
        );
    }

    private static LinkStep OnOptedOut(DirectLinkState state) =>
        state.Phase switch
        {
            LinkPhase.Idle or LinkPhase.Closed => Stay(state),
            LinkPhase.Offered or LinkPhase.Connecting or LinkPhase.Live => Close(state),
            _ => new(
                state with
                {
                    Phase = LinkPhase.Closed,
                },
                [new RaiseChange(LinkPhase.Closed)]
            ),
        };

    private static LinkStep Offer(DirectLinkState state, OfferTerms terms) =>
        new(
            new DirectLinkState(LinkPhase.Offered, terms.Sid, terms.Exp, OwnOffer: true, state.StaleUntil),
            [.. Release(state), new SendOffer(terms)]
        );

    private static LinkStep Close(DirectLinkState state) =>
        new(
            state with
            {
                Phase = LinkPhase.Closed,
            },
            [new SendClose(state.Sid), new DropSockets(), new RaiseChange(LinkPhase.Closed)]
        );

    private static ALinkEffect[] Release(DirectLinkState state) =>
        state.Phase is LinkPhase.Offered or LinkPhase.Connecting or LinkPhase.Live
            ? [new DropSockets()]
            : [];

    private static bool IsOpen(DirectLinkState state, LinkPhase phase, string sid) =>
        state.Phase == phase && state.Sid == sid;

    private static LinkStep Stay(DirectLinkState state) => new(state, []);
}
