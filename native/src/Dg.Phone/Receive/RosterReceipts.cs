using Dg.Phone.Store;

namespace Dg.Phone.Receive;

/// <summary>Remembers which roster offers a paired machine answered. It answers only after it applied the offer.</summary>
internal static class RosterReceipts
{
    private const string AskedPrefix = "roster_asked:";
    private const string AnsweredPrefix = "roster_answered:";
    private const string LastAskedSetting = "roster_last_asked";
    private const long AskAgainSeconds = 24 * 60 * 60;
    private const long ClockSkewSeconds = 60;

    public static long ReadAnswered(PhoneDb db, string npub) => Read(db, AnsweredPrefix + npub);

    /// <summary>The machine that got the last offer, so that the next round starts after it.</summary>
    public static string? ReadLastAsked(PhoneDb db) => SettingsJson.ReadString(db.GetJson(LastAskedSetting));

    public static bool TryAsk(PhoneDb db, string npub, long now)
    {
        if (Math.Abs(now - Read(db, AskedPrefix + npub)) < AskAgainSeconds)
            return false;
        db.SetJson(AskedPrefix + npub, SettingsJson.Number(now));
        db.SetJson(LastAskedSetting, SettingsJson.Quote(npub));
        return true;
    }

    public static void ForgetAsk(PhoneDb db, string npub) => db.DeleteJson(AskedPrefix + npub);

    public static void NoteAnswer(PhoneDb db, string npub, long answeredAt)
    {
        var asked = Read(db, AskedPrefix + npub);
        if (asked > 0 && answeredAt >= asked - ClockSkewSeconds)
            db.SetJson(AnsweredPrefix + npub, SettingsJson.Number(Math.Min(asked, answeredAt)));
    }

    private static long Read(PhoneDb db, string key) =>
        db.GetJson(key) is { } json ? SettingsJson.ReadLong(json) ?? 0 : 0;
}
