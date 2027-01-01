namespace Dg.Phone.Local;

internal static class LinksHandler
{
    public static LocalReply Handle(Func<List<LinkState>>? links) =>
        new()
        {
            Op = LocalProtocol.LinksOp,
            Ok = true,
            Links = links?.Invoke() ?? [],
        };
}
