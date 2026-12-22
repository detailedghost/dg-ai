namespace Dg.Phone.Local;

internal static class LinksHandler
{
    public static LocalReply Handle() => new() { Op = LocalProtocol.LinksOp, Ok = true, Links = [] };
}
