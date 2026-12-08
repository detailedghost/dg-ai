namespace Dg.Phone.Files;

internal sealed class DailyStarts
{
    private const long DaySeconds = 24 * 60 * 60;

    private readonly Dictionary<string, List<long>> _started = new(StringComparer.Ordinal);

    public bool TryStart(string key, long now)
    {
        if (!_started.TryGetValue(key, out var list))
        {
            list = [];
            _started[key] = list;
        }
        var cutoff = now - DaySeconds;
        var kept = 0;
        for (var i = 0; i < list.Count; i++)
        {
            if (list[i] > cutoff)
                list[kept++] = list[i];
        }
        list.RemoveRange(kept, list.Count - kept);
        if (list.Count >= FileRequestHandler.DailyRequestCap)
            return false;
        list.Add(now);
        return true;
    }
}
