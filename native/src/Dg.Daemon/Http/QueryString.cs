namespace Dg.Daemon.Http;

public static class QueryString
{
    public static string? Get(string query, string name)
    {
        var rest = query.AsSpan();
        while (!rest.IsEmpty)
        {
            var amp = rest.IndexOf('&');
            var pair = amp < 0 ? rest : rest[..amp];
            rest = amp < 0 ? default : rest[(amp + 1)..];
            if (pair.IsEmpty)
                continue;
            var eq = pair.IndexOf('=');
            var key = eq < 0 ? pair : pair[..eq];
            if (Decode(key) == name)
                return eq < 0 ? "" : Decode(pair[(eq + 1)..]);
        }
        return null;
    }

    private static string Decode(ReadOnlySpan<char> text)
    {
        var plain = text.ToString().Replace('+', ' ');
        try
        {
            return Uri.UnescapeDataString(plain);
        }
        catch (UriFormatException)
        {
            return plain;
        }
    }
}
