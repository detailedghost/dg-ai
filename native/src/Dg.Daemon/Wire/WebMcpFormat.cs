namespace Dg.Daemon.Wire;

public static class WebMcpFormat
{
    public const int ScriptMaxBytes = 262_144;
    public const int MaxScripts = 20;
    public const int MaxMatches = 10;
    public const int OriginMaxChars = 2048;

    public static bool IsDgToolName(string name)
    {
        ArgumentNullException.ThrowIfNull(name);
        if (!name.StartsWith("dg_", StringComparison.Ordinal))
            return false;
        var rest = name.AsSpan(3);
        var underscore = rest.IndexOf('_');
        if (underscore < 1 || underscore == rest.Length - 1)
            return false;
        foreach (var c in rest)
        {
            if (!WireScan.IsLowerAlnum(c) && c != '_')
                return false;
        }
        return true;
    }
}
