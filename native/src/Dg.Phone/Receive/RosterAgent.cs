namespace Dg.Phone.Receive;

public sealed record RosterAgent(string Handle, string Npub, string? Runtime = null);

public enum RosterIntent
{
    Offer,
    Reply,
    Update,
}

public static class AgentRuntimes
{
    public static string? Known(string? value) =>
        value is "claude" or "codex" or "grok" or "dg" ? value : null;
}

public static class RosterIntents
{
    public static string ToTag(this RosterIntent intent) =>
        intent switch
        {
            RosterIntent.Offer => "offer",
            RosterIntent.Reply => "reply",
            RosterIntent.Update => "update",
            _ => throw new ArgumentOutOfRangeException(nameof(intent)),
        };

    public static RosterIntent? FromTag(string? tag) =>
        tag switch
        {
            "offer" => RosterIntent.Offer,
            "reply" => RosterIntent.Reply,
            "update" => RosterIntent.Update,
            _ => null,
        };
}
