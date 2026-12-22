using Dg.Phone.Read;

namespace Dg.Phone.Cli.Verbs;

public static class ReadVerbs
{
    public static void Register(PhoneVerbTable table) => Register(table, ReadSeams.System);

    internal static void Register(PhoneVerbTable table, ReadSeams seams)
    {
        ArgumentNullException.ThrowIfNull(table);
        table.Add("messages", new MessagesCommand(seams));
        table.Add("unread", new UnreadCommand(seams));
        table.Add("watch", new WatchCommand(seams));
    }
}
