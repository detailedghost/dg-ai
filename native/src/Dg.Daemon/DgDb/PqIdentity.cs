namespace Dg.Daemon.DgDb;

/// <summary>Scanner with the meaning of <c>^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]{20,}$</c>.</summary>
internal static class PqIdentity
{
    private const string Prefix = "AGE-SECRET-KEY-PQ-1";
    private const int MinimumBody = 20;

    public static bool Is(ReadOnlySpan<char> line)
    {
        if (!line.StartsWith(Prefix, StringComparison.Ordinal))
            return false;
        var body = line[Prefix.Length..];
        if (body.Length < MinimumBody)
            return false;
        foreach (var c in body)
        {
            if (!IsBech32Upper(c))
                return false;
        }
        return true;
    }

    private static bool IsBech32Upper(char c) =>
        c is '0' or (>= '2' and <= '9') or 'A' or (>= 'C' and <= 'H') or (>= 'J' and <= 'N') or (>= 'P' and <= 'Z');
}
