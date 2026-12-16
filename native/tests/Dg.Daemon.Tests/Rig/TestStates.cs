namespace Dg.Daemon.Tests.Rig;

internal static class TestStates
{
    public const string LoopbackName = "127.0.0.1";

    public static readonly DateTimeOffset Epoch = new(2026, 3, 14, 9, 0, 0, TimeSpan.Zero);

    public static DaemonState Start(int port = 4100, string instanceId = "instance-1", string wsl = "n/a") =>
        DaemonState.Start(new DaemonIdentity(instanceId, "daemon-1", port, wsl));

    public static MessageFacts Facts(DateTimeOffset? now = null) => new(now ?? Epoch);

    public static HttpRequestReceived Get(long id, string path, string? host, string? origin = null) =>
        Request(id, "GET", path, host, origin);

    public static HttpRequestReceived Request(long id, string method, string path, string? host, string? origin = null)
    {
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (host is not null)
            headers["Host"] = host;
        if (origin is not null)
            headers["Origin"] = origin;
        return new HttpRequestReceived(id, new DaemonRequest(method, path, headers, ReadOnlyMemory<byte>.Empty));
    }

    public static string Loopback(int port) => $"{LoopbackName}:{port}";
}
