using Dg.Phone.Send.Text;

namespace Dg.Phone.Cli.Verbs;

public static class SendVerbs
{
    public static void Register(PhoneVerbTable table) => table.Add("text", new TextVerb(TextSeams.Default));
}
