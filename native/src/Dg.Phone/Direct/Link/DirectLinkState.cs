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

/// <param name="StaleUntil">The peer sent each offer with this expiry or an earlier one before its last close.</param>
internal sealed record DirectLinkState(
    LinkPhase Phase,
    string Sid = "",
    long Exp = 0,
    bool OwnOffer = false,
    long StaleUntil = 0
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
