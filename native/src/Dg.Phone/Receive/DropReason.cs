namespace Dg.Phone.Receive;

public enum DropReason
{
    NotAddressed,
    CouldNotOpen,
    NotChat,
    TooOld,
    NoMatch,
    TooLarge,
    AheadOfClock,
}

public sealed record Dropped(string Id, DropReason Reason, string? PubkeyPrefix = null)
{
    public string Text => Reason.ToText();

    public string LogLine() => $"phone: dropped {PubkeyPrefix ?? "unknown"}: {Text}";
}

public static class DropReasons
{
    public const int PubkeyPrefixLength = 8;

    public static string ToText(this DropReason reason) =>
        reason switch
        {
            DropReason.NotAddressed => "not addressed to a loaded key",
            DropReason.CouldNotOpen => "could not open the wrap",
            DropReason.NotChat => "not a chat message",
            DropReason.TooOld => "older than the message window",
            DropReason.NoMatch => "no matching contact or invite",
            DropReason.TooLarge => "thread is too large",
            DropReason.AheadOfClock => "ahead of the clock",
            _ => throw new ArgumentOutOfRangeException(nameof(reason)),
        };

    public static string ShortPubkey(string pubkey) =>
        pubkey.Length <= PubkeyPrefixLength ? pubkey : pubkey[..PubkeyPrefixLength];
}
