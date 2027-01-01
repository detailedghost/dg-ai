namespace Dg.Phone.Direct.Link;

internal enum LinkPhase
{
    Idle,
    Offered,
    Connecting,
    Live,
    Reset,
    Closed,
    Unreachable,
    NoAnswer,
}

/// <param name="StaleUntil">A later offer or a close of the peer replaced each offer up to this expiry.</param>
/// <param name="IsRefused">The peer closed, and only a new offer of the peer opens the link again.</param>
/// <param name="IsLastOffer">The peer closed earlier. The next own offer without an answer makes that close count.</param>
internal sealed record DirectLinkState(
    LinkPhase Phase,
    string Sid = "",
    long Exp = 0,
    bool OwnOffer = false,
    long StaleUntil = 0,
    bool IsRefused = false,
    bool IsLastOffer = false
)
{
    public static DirectLinkState Idle { get; } = new(LinkPhase.Idle);

    public bool HoldsSlot => Phase is LinkPhase.Connecting or LinkPhase.Live;
}

internal static class LinkPhases
{
    public static string Word(LinkPhase phase) =>
        phase switch
        {
            LinkPhase.Idle => "idle",
            LinkPhase.Offered => "offered",
            LinkPhase.Connecting => "connecting",
            LinkPhase.Live => "live",
            LinkPhase.Reset => "reset",
            LinkPhase.Closed => "closed",
            LinkPhase.Unreachable => "unreachable",
            LinkPhase.NoAnswer => "no-answer",
            _ => throw new ArgumentOutOfRangeException(nameof(phase)),
        };
}
