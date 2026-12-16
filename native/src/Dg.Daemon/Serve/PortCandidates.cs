using Dg.Core.Json;
using Dg.Daemon.Errors;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Serve;

public static class PortCandidates
{
    private const int MaxTcpPort = 65_535;

    public static IReadOnlyList<int> For(IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(env);
        if (!env.TryGetValue("DG_PORT", out var pinned) || pinned is null)
        {
            var ports = new int[ChatFormat.PortFallbackCount + 1];
            for (var i = 0; i < ports.Length; i++)
                ports[i] = ChatFormat.DefaultPort + i;
            return ports;
        }
        return TryParse(pinned, out var port)
            ? [port]
            : throw new DaemonCliException($"DG_PORT must be an integer from 1 to {MaxTcpPort}, got \"{pinned}\"");
    }

    private static bool TryParse(string raw, out int port)
    {
        var number = JsNumberParser.Parse(raw);
        port = number is >= 1 and <= MaxTcpPort && number == Math.Truncate(number) ? (int)number : 0;
        return port != 0;
    }
}
