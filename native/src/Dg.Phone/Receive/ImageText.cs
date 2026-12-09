namespace Dg.Phone.Receive;

public static class ImageText
{
    public const string Image = "[image]";
    public const string Pending = "[image pending]";
    public const string WormholeScheme = "dg-wormhole:";

    public static string Unavailable(string reason) => $"[image unavailable: {reason}]";
}
