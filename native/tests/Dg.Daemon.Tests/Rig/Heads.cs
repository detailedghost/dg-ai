namespace Dg.Daemon.Tests.Rig;

internal static class Heads
{
    public static DaemonRequest Of(string method, string path, string query = "", params (string Name, string Value)[] headers)
    {
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (name, value) in headers)
            map[name] = value;
        return new DaemonRequest(method, path, map, ReadOnlyMemory<byte>.Empty) { Query = query };
    }

    public static string Text(DaemonResponse? response) =>
        response is null ? "" : System.Text.Encoding.UTF8.GetString(response.Body.Span);
}
