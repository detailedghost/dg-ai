using System.Text;

namespace Dg.Daemon.Jobs;

public static class JobNotify
{
    private const int PreviewItems = 5;
    private const int MaxTitleChars = 200;

    public static string Body(string name, IReadOnlyList<string> titles)
    {
        ArgumentNullException.ThrowIfNull(titles);
        var text = new StringBuilder($"scheduled job \"{name}\" reported {titles.Count} new item(s):");
        var shown = Math.Min(titles.Count, PreviewItems);
        for (var i = 0; i < shown; i++)
            text.Append("\n- ").Append(Sanitize.Apply(Clip(titles[i])));
        if (titles.Count > shown)
            text.Append($"\n- ...and {titles.Count - shown} more");
        return text.ToString();
    }

    private static string Clip(string title)
    {
        if (title.Length <= MaxTitleChars)
            return title;
        var end = char.IsHighSurrogate(title[MaxTitleChars - 1]) ? MaxTitleChars - 1 : MaxTitleChars;
        return title[..end];
    }
}
