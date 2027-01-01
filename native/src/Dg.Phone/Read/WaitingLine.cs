using System.Globalization;
using System.Text;
using Dg.Phone.Crypto;

namespace Dg.Phone.Read;

internal static class WaitingLine
{
    private const long MaxIndex = 4_294_967_294;

    public static string? Build(IReadOnlyList<(string Ext, long Count)> waiting, bool text = false)
    {
        if (waiting.Count == 0)
            return null;
        List<(string Ext, long Count)> ordered = [.. waiting.Where(static w => IsIndex(w.Ext)).OrderBy(static w => long.Parse(w.Ext, CultureInfo.InvariantCulture))];
        ordered.AddRange(waiting.Where(static w => !IsIndex(w.Ext)));
        var total = 0L;
        var counts = new StringBuilder();
        var map = new StringBuilder("{\"waiting\":{");
        for (var i = 0; i < ordered.Count; i++)
        {
            total += ordered[i].Count;
            if (i > 0)
            {
                counts.Append(", ");
                map.Append(',');
            }
            counts.Append(ordered[i].Ext).Append(' ').Append(ordered[i].Count.ToString(CultureInfo.InvariantCulture));
            EventId.AppendString(map, ordered[i].Ext);
            map.Append(':').Append(ordered[i].Count.ToString(CultureInfo.InvariantCulture));
        }
        var line = $"{total.ToString(CultureInfo.InvariantCulture)} unread for other agents: {counts}; read them with --as <ext>";
        if (text)
            return line;
        map.Append("},\"line\":");
        EventId.AppendString(map, line);
        return map.Append('}').ToString();
    }

    private static bool IsIndex(string key) =>
        key.Length is > 0 and <= 10
        && key.All(static c => c is >= '0' and <= '9')
        && (key.Length == 1 || key[0] != '0')
        && long.Parse(key, CultureInfo.InvariantCulture) <= MaxIndex;
}
