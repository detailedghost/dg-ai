using Dg.Core.Url;

namespace Dg.Daemon.Wire;

public static class PhiSites
{
    public const int Max = 256;

    public static bool IsSiteKey(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        return ParseKey(value) is not null;
    }

    internal static WhatwgUrl? ParseKey(string value)
    {
        if (!IsSiteKeyShape(value) || !WhatwgUrl.TryParse(value, out var url))
            return null;
        return HasValidLabels(url.Hostname) && url.Port != "0" && url.Origin == value ? url : null;
    }

    private static bool IsSiteKeyShape(string value)
    {
        var rest = value.StartsWith("https://", StringComparison.Ordinal) ? 8
            : value.StartsWith("http://", StringComparison.Ordinal) ? 7
            : -1;
        if (rest < 0 || rest == value.Length)
            return false;
        for (var i = rest; i < value.Length; i++)
        {
            if (!WireScan.IsLowerAlnum(value[i]) && value[i] is not ('.' or ':' or '[' or ']' or '-'))
                return false;
        }
        return true;
    }

    private static bool HasValidLabels(string hostname)
    {
        if (hostname.StartsWith('['))
            return true;
        foreach (var label in hostname.Split('.'))
        {
            if (label.Length == 0 || label[0] == '-' || label[^1] == '-')
                return false;
        }
        return true;
    }
}
