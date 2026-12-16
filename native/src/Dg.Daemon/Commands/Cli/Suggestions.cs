namespace Dg.Daemon.Commands.Cli;

/// <summary>Port of commander 15 suggestSimilar.</summary>
public static class Suggestions
{
    private const int MaxDistance = 3;
    private const double MinSimilarity = 0.4;

    public static string Similar(string word, IReadOnlyList<string> candidates)
    {
        ArgumentNullException.ThrowIfNull(word);
        ArgumentNullException.ThrowIfNull(candidates);
        if (candidates.Count == 0)
            return "";
        var searchingOptions = word.StartsWith("--", StringComparison.Ordinal);
        var target = searchingOptions ? word[2..] : word;
        var seen = new HashSet<string>(StringComparer.Ordinal);
        List<string> similar = [];
        var bestDistance = MaxDistance;
        foreach (var raw in candidates)
        {
            if (!seen.Add(raw))
                continue;
            var candidate = searchingOptions ? Slice2(raw) : raw;
            if (candidate.Length <= 1)
                continue;
            var distance = EditDistance(target, candidate);
            var length = Math.Max(target.Length, candidate.Length);
            var similarity = (double)(length - distance) / length;
            if (similarity <= MinSimilarity)
                continue;
            if (distance < bestDistance)
            {
                bestDistance = distance;
                similar = [candidate];
            }
            else if (distance == bestDistance)
            {
                similar.Add(candidate);
            }
        }
        similar.Sort(StringComparer.Ordinal);
        if (searchingOptions)
        {
            for (var index = 0; index < similar.Count; index++)
                similar[index] = "--" + similar[index];
        }
        return similar.Count switch
        {
            0 => "",
            1 => $"\n(Did you mean {similar[0]}?)",
            _ => $"\n(Did you mean one of {string.Join(", ", similar)}?)",
        };
    }

    private static string Slice2(string text) => text.Length <= 2 ? "" : text[2..];

    private static int EditDistance(string a, string b)
    {
        if (Math.Abs(a.Length - b.Length) > MaxDistance)
            return Math.Max(a.Length, b.Length);
        var d = new int[a.Length + 1, b.Length + 1];
        for (var i = 0; i <= a.Length; i++)
            d[i, 0] = i;
        for (var j = 0; j <= b.Length; j++)
            d[0, j] = j;
        for (var j = 1; j <= b.Length; j++)
        {
            for (var i = 1; i <= a.Length; i++)
            {
                var cost = a[i - 1] == b[j - 1] ? 0 : 1;
                d[i, j] = Math.Min(Math.Min(d[i - 1, j] + 1, d[i, j - 1] + 1), d[i - 1, j - 1] + cost);
                if (i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1])
                    d[i, j] = Math.Min(d[i, j], d[i - 2, j - 2] + 1);
            }
        }
        return d[a.Length, b.Length];
    }
}
