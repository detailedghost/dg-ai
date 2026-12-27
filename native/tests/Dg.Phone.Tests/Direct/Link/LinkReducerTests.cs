using System.Net;
using Dg.Phone.Direct.Link;
using Dg.Phone.Direct.Offer;

namespace Dg.Phone.Tests.Direct.Link;

public sealed class LinkReducerTests
{
    private const string Sid = "aa";
    private const string Other = "bb";
    private const string Next = "cc";

    private static readonly PeerTerms Peer = new(
        "fp",
        [new DirectCandidate(DirectTransport.Tcp, DirectKind.Lan, new IPEndPoint(0x0100000a, 9))]
    );

    private static DirectLinkState In(string phase, bool own = true) =>
        phase == nameof(LinkPhase.Idle)
            ? DirectLinkState.Idle
            : new(Enum.Parse<LinkPhase>(phase), Sid, 100, own);

    private static string Describe(LinkStep step) =>
        $"{step.State.Phase}{(step.State.IsRefused ? "!" : "")}{(step.State.IsLastOffer ? "?" : "")}:{step.State.Sid}"
        + string.Concat(
            step.Effects.Select(static effect =>
                effect switch
                {
                    SendOffer offer => $" offer({offer.Terms.Sid})",
                    SendAnswer answer => $" answer({answer.Terms.Sid})",
                    SendClose close => $" close({close.Sid})",
                    ConnectPeer => " connect",
                    DropSockets => " drop",
                    RaiseChange change => $" raise({change.Phase})",
                    _ => " ?",
                }
            )
        );

    [Theory]
    [InlineData("Idle", "Offered:cc offer(cc)")]
    [InlineData("Offered", "Offered:cc drop offer(cc)")]
    [InlineData("Connecting", "Connecting:aa")]
    [InlineData("Live", "Live:aa")]
    [InlineData("Reset", "Offered:cc offer(cc)")]
    [InlineData("Closed", "Offered:cc offer(cc)")]
    [InlineData("Unreachable", "Offered:cc offer(cc)")]
    [InlineData("NoAnswer", "Offered:cc offer(cc)")]
    public void Reduce_OfferDue_GivesOneStateAndEffects(string phase, string expected) =>
        Assert.Equal(
            expected,
            Describe(LinkReducer.Reduce(In(phase), new OfferDue(new(Next, 200), HasRoom: true)))
        );

    [Theory]
    [InlineData("Idle", true, false, "Connecting:bb answer(bb)")]
    [InlineData("Offered", true, false, "Connecting:bb drop answer(bb)")]
    [InlineData("Offered", true, true, "Offered:cc drop offer(cc)")]
    [InlineData("Connecting", true, false, "Connecting:bb drop answer(bb)")]
    [InlineData("Connecting", true, true, "Offered:cc drop offer(cc)")]
    [InlineData("Connecting", false, true, "Connecting:bb drop answer(bb)")]
    [InlineData("Live", true, false, "Live:aa")]
    [InlineData("Live", false, true, "Live:aa")]
    [InlineData("Reset", true, true, "Connecting:bb answer(bb)")]
    [InlineData("Closed", true, true, "Connecting:bb answer(bb)")]
    [InlineData("Unreachable", true, true, "Connecting:bb answer(bb)")]
    [InlineData("NoAnswer", true, true, "Connecting:bb answer(bb)")]
    public void Reduce_PeerOffered_GivesOneStateAndEffects(
        string phase,
        bool own,
        bool isLower,
        string expected
    ) =>
        Assert.Equal(
            expected,
            Describe(
                LinkReducer.Reduce(
                    In(phase, own),
                    new PeerOffered(new(Other, 101), Peer, isLower, new(Next, 200), HasRoom: true)
                )
            )
        );

    [Theory]
    [InlineData(100)]
    [InlineData(99)]
    public void Reduce_OlderOfferWhileConnecting_IsIgnored(long exp) =>
        Assert.Equal(
            "Connecting:aa",
            Describe(
                LinkReducer.Reduce(
                    In("Connecting", own: false),
                    new PeerOffered(new(Other, exp), Peer, false, null, HasRoom: true)
                )
            )
        );

    [Fact]
    public void Reduce_CrossingAtTheRateLimit_KeepsTheOwnOffer() =>
        Assert.Equal(
            "Offered:aa",
            Describe(
                LinkReducer.Reduce(
                    In("Offered"),
                    new PeerOffered(new(Other, 101), Peer, true, null, HasRoom: true)
                )
            )
        );

    [Theory]
    [InlineData("Idle")]
    [InlineData("Offered")]
    [InlineData("Reset")]
    public void Reduce_NinthLink_IsRefused(string phase)
    {
        var state = In(phase);

        Assert.Equal(
            state with { StaleUntil = 100 },
            LinkReducer
                .Reduce(state, new PeerOffered(new(Other, 101), Peer, false, null, HasRoom: false))
                .State
        );
        Assert.Empty(LinkReducer.Reduce(state, new OfferDue(new(Next, 200), HasRoom: false)).Effects);
    }

    [Theory]
    [InlineData("Offered", "Connecting:aa connect")]
    [InlineData("Idle", "Idle:")]
    [InlineData("Connecting", "Connecting:aa")]
    [InlineData("Live", "Live:aa")]
    [InlineData("Reset", "Reset:aa")]
    [InlineData("Closed", "Closed:aa")]
    [InlineData("Unreachable", "Unreachable:aa")]
    [InlineData("NoAnswer", "NoAnswer:aa")]
    public void Reduce_PeerAnswered_GivesOneStateAndEffects(string phase, string expected) =>
        Assert.Equal(
            expected,
            Describe(LinkReducer.Reduce(In(phase), new PeerAnswered(Sid, Peer, HasRoom: true)))
        );

    [Fact]
    public void Reduce_AnswerForTheNinthLink_IsClosed() =>
        Assert.Equal(
            "Closed:aa close(aa) drop raise(Closed)",
            Describe(LinkReducer.Reduce(In("Offered"), new PeerAnswered(Sid, Peer, HasRoom: false)))
        );

    [Theory]
    [InlineData("Idle", "Idle:")]
    [InlineData("Offered", "Closed!:aa drop raise(Closed)")]
    [InlineData("Connecting", "Closed!:aa drop raise(Closed)")]
    [InlineData("Live", "Closed!:aa drop raise(Closed)")]
    [InlineData("Reset", "Closed!:aa raise(Closed)")]
    [InlineData("Closed", "Closed!:aa")]
    [InlineData("Unreachable", "Closed!:aa raise(Closed)")]
    [InlineData("NoAnswer", "Closed!:aa raise(Closed)")]
    public void Reduce_PeerClosed_GivesOneStateAndEffects(string phase, string expected) =>
        Assert.Equal(expected, Describe(LinkReducer.Reduce(In(phase), new PeerClosed(Sid, 0))));

    [Theory]
    [InlineData("Idle", "Idle:")]
    [InlineData("Offered", "Closed:aa close(aa) drop raise(Closed)")]
    [InlineData("Connecting", "Closed:aa close(aa) drop raise(Closed)")]
    [InlineData("Live", "Closed:aa close(aa) drop raise(Closed)")]
    [InlineData("Reset", "Closed:aa close(aa) raise(Closed)")]
    [InlineData("Closed", "Closed:aa close(aa)")]
    [InlineData("Unreachable", "Closed:aa close(aa) raise(Closed)")]
    [InlineData("NoAnswer", "Closed:aa close(aa) raise(Closed)")]
    public void Reduce_OptedOut_GivesOneStateAndEffects(string phase, string expected) =>
        Assert.Equal(expected, Describe(LinkReducer.Reduce(In(phase), new OptedOut())));

    public static TheoryData<string, string, string> SocketEvents
    {
        get
        {
            var data = new TheoryData<string, string, string>();
            foreach (var phase in Enum.GetNames<LinkPhase>())
            {
                var same = phase == "Idle" ? "Idle:" : $"{phase}:aa";
                data.Add(phase, "opened", phase == "Connecting" ? "Live:aa raise(Live)" : same);
                data.Add(phase, "ended", phase == "Live" ? "Reset:aa drop raise(Reset)" : same);
                data.Add(phase, "expired", phase == "Offered" ? "NoAnswer:aa drop" : same);
                data.Add(phase, "failed", phase == "Connecting" ? "Unreachable:aa drop" : same);
            }
            return data;
        }
    }

    private static ALinkInput SocketEvent(string name, string sid) =>
        name switch
        {
            "opened" => new LinkOpened(sid),
            "ended" => new LinkEnded(sid),
            "expired" => new OfferExpired(sid),
            _ => new ConnectFailed(sid),
        };

    [Theory]
    [MemberData(nameof(SocketEvents))]
    public void Reduce_SocketEvent_GivesOneStateAndEffects(string phase, string name, string expected) =>
        Assert.Equal(expected, Describe(LinkReducer.Reduce(In(phase), SocketEvent(name, Sid))));

    [Theory]
    [MemberData(nameof(SocketEvents))]
    public void Reduce_MessageOfAnotherSid_ChangesNothing(string phase, string name, string expected)
    {
        Assert.NotNull(expected);
        var state = In(phase);

        Assert.Equal(new LinkStep(state, []).State, LinkReducer.Reduce(state, SocketEvent(name, Other)).State);
        Assert.Empty(LinkReducer.Reduce(state, new PeerClosed(Other, 0)).Effects);
        Assert.Empty(LinkReducer.Reduce(state, new PeerAnswered(Other, Peer, true)).Effects);
    }

    [Theory]
    [InlineData("Offered", "offered")]
    [InlineData("Connecting", "connecting")]
    [InlineData("Live", "live")]
    [InlineData("Reset", "reset")]
    [InlineData("Closed", "closed")]
    [InlineData("Unreachable", "unreachable")]
    [InlineData("NoAnswer", "no-answer")]
    public void Word_EachState_IsTheReportedWord(string phase, string expected) =>
        Assert.Equal(expected, LinkPhases.Word(Enum.Parse<LinkPhase>(phase)));

    [Theory]
    [InlineData("Idle", true, true, 101)]
    [InlineData("Offered", true, true, 101)]
    [InlineData("Offered", true, false, 101)]
    [InlineData("Offered", false, true, 101)]
    [InlineData("Connecting", true, true, 101)]
    [InlineData("Connecting", true, true, 100)]
    [InlineData("Connecting", false, true, 101)]
    [InlineData("Live", true, true, 101)]
    [InlineData("Reset", true, true, 101)]
    [InlineData("Closed", true, true, 101)]
    [InlineData("NoAnswer", true, true, 101)]
    public void Replaces_AgreesWithTheReducerOnWhetherANewOfferIsSent(
        string phase,
        bool own,
        bool isLower,
        long exp
    )
    {
        var state = In(phase, own);
        var terms = new OfferTerms(Other, exp);

        var step = LinkReducer.Reduce(
            state,
            new PeerOffered(terms, Peer, isLower, new(Next, 200), HasRoom: true)
        );

        Assert.Equal(
            step.Effects.OfType<SendOffer>().Any(),
            LinkReducer.Replaces(state, terms, isLower, hasRoom: true)
        );
    }

    [Fact]
    public void Replaces_NoRoom_IsFalse() =>
        Assert.False(LinkReducer.Replaces(In("Offered"), new(Other, 101), isLower: true, hasRoom: false));

    [Theory]
    [InlineData("Unreachable")]
    [InlineData("NoAnswer")]
    [InlineData("Reset")]
    public void Reduce_PeerClosesAfterTheAttemptFailed_EndsClosed(string phase) =>
        Assert.Equal(
            "Closed!:aa raise(Closed)",
            Describe(LinkReducer.Reduce(In(phase), new PeerClosed(Sid, 0)))
        );

    private static LinkStep OnPeerOffer(DirectLinkState state, long exp) =>
        LinkReducer.Reduce(
            state,
            new PeerOffered(new(Other, exp), Peer, false, null, HasRoom: true)
        );

    [Theory]
    [InlineData("Offered", "Closed:aa", 300, "Closed!:aa")]
    [InlineData("Offered", "Closed:aa", 301, "Connecting:bb answer(bb)")]
    [InlineData("Live", "Closed:aa", 300, "Closed!:aa")]
    [InlineData("Reset", "Closed:aa", 300, "Closed!:aa")]
    public void Reduce_OfferSentBeforeTheClose_IsIgnored(string phase, string closed, long exp, string expected)
    {
        var state = LinkReducer.Reduce(In(phase), new PeerClosed(Sid, 300)).State;

        Assert.Equal(closed, $"{state.Phase}:{state.Sid}");
        Assert.Equal(expected, Describe(OnPeerOffer(state, exp)));
    }

    [Theory]
    [InlineData("fails", 199, "Unreachable:bb")]
    [InlineData("fails", 200, "Connecting:bb answer(bb)")]
    [InlineData("ends", 199, "Reset:bb")]
    [InlineData("ends", 200, "Connecting:bb answer(bb)")]
    public void Reduce_OfferOlderThanTheLastOne_IsIgnoredAfterTheAttempt(string outcome, long exp, string expected)
    {
        var state = OnPeerOffer(DirectLinkState.Idle, 200).State;
        ALinkInput[] inputs =
            outcome == "fails" ? [new ConnectFailed(Other)] : [new LinkOpened(Other), new LinkEnded(Other)];
        foreach (var input in inputs)
            state = LinkReducer.Reduce(state, input).State;

        Assert.Equal(expected, Describe(OnPeerOffer(state, exp)));
    }

    [Fact]
    public void Reduce_OwnOfferReplacesAPeerOffer_TheOlderPeerOfferIsStale()
    {
        var crossed = LinkReducer.Reduce(
            In("Offered"),
            new PeerOffered(new(Other, 300), Peer, true, new(Next, 400), HasRoom: true)
        ).State;
        var ended = LinkReducer.Reduce(crossed, new OfferExpired(Next)).State;

        Assert.Equal("NoAnswer:cc", Describe(OnPeerOffer(ended, 299)));
    }

    [Fact]
    public void Reduce_NewerOfferOnALiveLink_MakesTheOlderOneStale()
    {
        var live = OnPeerOffer(In("Live"), 300).State;
        var reset = LinkReducer.Reduce(live, new LinkEnded(Sid)).State;

        Assert.Equal("Reset:aa", Describe(OnPeerOffer(reset, 299)));
    }

    [Fact]
    public void Reduce_CloseArrivesBeforeItsOffer_TheOfferIsIgnored()
    {
        var state = LinkReducer.Reduce(DirectLinkState.Idle, new PeerClosed(Other, 300)).State;

        Assert.Equal("Closed!:", Describe(OnPeerOffer(state, 300)));
        Assert.Equal("Connecting:bb answer(bb)", Describe(OnPeerOffer(state, 301)));
    }

    [Theory]
    [InlineData("Offered", "Closed!:aa drop raise(Closed)")]
    [InlineData("Connecting", "Connecting!:aa")]
    [InlineData("Live", "Live!:aa")]
    [InlineData("Closed", "Closed!:aa")]
    [InlineData("Reset", "Closed!:aa raise(Closed)")]
    [InlineData("Unreachable", "Closed!:aa raise(Closed)")]
    [InlineData("NoAnswer", "Closed!:aa raise(Closed)")]
    public void Reduce_LateCloseOfAnEarlierSid_RefusesOwnOffersButEndsNoOpenLink(string phase, string expected) =>
        Assert.Equal(expected, Describe(LinkReducer.Reduce(In(phase), new PeerClosed(Other, 300))));

    [Theory]
    [InlineData(301, "Unreachable:bb")]
    [InlineData(300, "Closed!:bb raise(Closed)")]
    public void Reduce_LateCloseAfterALaterPeerOffer_IsIgnored(long offered, string expected)
    {
        var state = OnPeerOffer(DirectLinkState.Idle, offered).State;
        state = LinkReducer.Reduce(state, new ConnectFailed(Other)).State;

        Assert.Equal(expected, Describe(LinkReducer.Reduce(state, new PeerClosed(Sid, 300))));
    }

    [Theory]
    [InlineData("Connecting", 300, "Unreachable!:aa drop")]
    [InlineData("Connecting", 301, "Unreachable:aa drop")]
    [InlineData("Live", 300, "Reset!:aa drop raise(Reset)")]
    [InlineData("Live", 301, "Reset:aa drop raise(Reset)")]
    public void Reduce_LateCloseDuringAnAttempt_RefusesOwnOffersUntilThePeerOffers(string phase, long exp, string expected)
    {
        var state = LinkReducer.Reduce(In(phase) with { Exp = 1000 }, new PeerClosed(Other, 300)).State;
        state = OnPeerOffer(state, exp).State;
        ALinkInput end = phase == "Live" ? new LinkEnded(Sid) : new ConnectFailed(Sid);

        Assert.Equal(expected, Describe(LinkReducer.Reduce(state, end)));
    }

    [Theory]
    [InlineData("Idle", Other, false, "Idle?:")]
    [InlineData("Offered", Other, true, "Offered?:aa")]
    [InlineData("Connecting", Other, true, "Connecting?:aa")]
    [InlineData("Live", Other, true, "Live?:aa")]
    [InlineData("NoAnswer", Other, true, "NoAnswer?:aa")]
    [InlineData("Unreachable", Sid, false, "Unreachable?:aa")]
    [InlineData("Connecting", Sid, false, "Unreachable?:aa drop")]
    [InlineData("Connecting", Sid, true, "Closed!:aa drop raise(Closed)")]
    [InlineData("Live", Sid, false, "Closed!:aa drop raise(Closed)")]
    [InlineData("Reset", Sid, false, "Closed!:aa raise(Closed)")]
    public void Reduce_CloseFromBeforeTheOptIn_RefusesOwnOffersAtOnceOnlyForALinkOfThisSession(
        string phase,
        string sid,
        bool own,
        string expected
    )
    {
        var step = LinkReducer.Reduce(In(phase, own), new PeerClosed(sid, 300, IsEarlier: true));

        Assert.Equal(expected, Describe(step));
        Assert.Equal(300, step.State.StaleUntil);
    }

    [Theory]
    [InlineData("unanswered", "NoAnswer!?:cc drop")]
    [InlineData("not sent", "NoAnswer?:cc drop")]
    [InlineData("answered", "Connecting:cc connect")]
    [InlineData("answered without a slot", "Closed:cc close(cc) drop raise(Closed)")]
    [InlineData("peer offers", "Connecting:bb drop answer(bb)")]
    public void Reduce_OwnOfferAfterAnEarlierClose_IsTheLastOneOnlyWithoutAnAnswer(string outcome, string expected)
    {
        var closed = LinkReducer.Reduce(In("Idle"), new PeerClosed(Other, 300, IsEarlier: true)).State;
        var offered = LinkReducer.Reduce(closed, new OfferDue(new(Next, 1000), HasRoom: true)).State;
        ALinkInput input = outcome switch
        {
            "unanswered" => new OfferExpired(Next, IsUnanswered: true),
            "not sent" => new OfferExpired(Next),
            "answered" => new PeerAnswered(Next, Peer, HasRoom: true),
            "answered without a slot" => new PeerAnswered(Next, Peer, HasRoom: false),
            _ => new PeerOffered(new(Other, 301), Peer, false, null, HasRoom: true),
        };

        Assert.Equal(expected, Describe(LinkReducer.Reduce(offered, input)));
    }

    [Theory]
    [InlineData(300, "Closed!:aa")]
    [InlineData(301, "Closed:aa")]
    public void Reduce_PeerOffersAfterItsCloseButNoSlotIsFree_AllowsOwnOffersAgain(long exp, string expected)
    {
        var closed = LinkReducer.Reduce(In("Live"), new PeerClosed(Sid, 300)).State;
        var offer = new PeerOffered(new(Other, exp), Peer, false, null, HasRoom: false);

        var offered = LinkReducer.Reduce(closed, offer);

        Assert.Equal(expected, Describe(offered));
        Assert.Equal(expected, Describe(LinkReducer.Reduce(offered.State, new PeerClosed(Next, 300))));
    }

    [Fact]
    public void Reduce_OwnOfferWithoutAnAnswerAndWithoutAClose_IsNotTheLastOne() =>
        Assert.Equal(
            "NoAnswer:aa drop",
            Describe(LinkReducer.Reduce(In("Offered"), new OfferExpired(Sid, IsUnanswered: true)))
        );

    [Fact]
    public void Reduce_OwnOfferAfterThePeerClosed_KeepsTheEarlierPeerOffersStale()
    {
        var closed = LinkReducer.Reduce(In("Live"), new PeerClosed(Sid, 300)).State;
        var again = LinkReducer.Reduce(closed, new OfferDue(new(Next, 1000), HasRoom: true)).State;

        Assert.Equal("Offered:cc", Describe(OnPeerOffer(again, 300)));
        Assert.False(LinkReducer.Replaces(again, new(Other, 300), isLower: true, hasRoom: true));
        Assert.True(LinkReducer.Replaces(again, new(Other, 301), isLower: true, hasRoom: true));
    }

    [Fact]
    public void Reduce_LateCloseOfAnEarlierSid_KeepsTheLaterLimit()
    {
        var closed = LinkReducer.Reduce(In("Live"), new PeerClosed(Sid, 300)).State;
        var late = LinkReducer.Reduce(closed, new PeerClosed(Other, 200)).State;

        Assert.Equal("Closed!:aa", Describe(OnPeerOffer(late, 300)));
    }
}
