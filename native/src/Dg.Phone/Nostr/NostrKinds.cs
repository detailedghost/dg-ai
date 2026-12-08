namespace Dg.Phone.Nostr;

public static class NostrKinds
{
    public const int Seal = 13;
    public const int Chat = 14;
    public const int GiftWrap = 1059;
    public const int EphemeralGiftWrap = 21059;
    public const int Presence = 25017;
}

public static class NostrTags
{
    public const string Ack = "dg-ack";
    public const string ProbeTopic = "dg-probe";
}
