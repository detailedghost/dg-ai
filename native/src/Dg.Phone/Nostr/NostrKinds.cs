namespace Dg.Phone.Nostr;

public static class NostrKinds
{
    public const int Seal = 13;
    public const int Chat = 14;
    public const int FileMessage = 15;
    public const int GiftWrap = 1059;
    public const int EphemeralGiftWrap = 21059;
    public const int FileRequest = 25015;
    public const int Receipt = 25016;
    public const int Presence = 25017;
    public const int Roster = 25018;
    public const int DirectOffer = 25019;

    public static bool IsControl(int kind) => kind is FileRequest or Receipt or Presence or Roster;
}

public static class NostrTags
{
    public const string Ack = "dg-ack";
    public const string Busy = "dg-busy";
    public const string Call = "dg-call";
    public const string Direct = "dg-direct";
    public const string Ext = "dg-ext";
    public const string FromExt = "dg-from-ext";
    public const string Phi = "dg-phi";
    public const string ProbeTopic = "dg-probe";
    public const string SelfName = "dg-as";
}
