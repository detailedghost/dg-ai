using System.Text;

namespace Dg.Daemon.Jobs;

public static class JobNotify
{
    private const int PreviewItems = 5;

    public static string Body(string name, IReadOnlyList<string> titles)
    {
        ArgumentNullException.ThrowIfNull(titles);
        var text = new StringBuilder($"scheduled job \"{name}\" reported {titles.Count} new item(s):");
        var shown = Math.Min(titles.Count, PreviewItems);
        for (var i = 0; i < shown; i++)
            text.Append("\n- ").Append(titles[i]);
        if (titles.Count > shown)
            text.Append($"\n- ...and {titles.Count - shown} more");
        return text.ToString();
    }
}
