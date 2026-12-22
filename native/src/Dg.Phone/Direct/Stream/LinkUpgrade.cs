using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using Dg.Core.Transport.WebSockets;
using Dg.Phone.Relay;

namespace Dg.Phone.Direct;

internal static class LinkUpgrade
{
    private const int NonceBytes = 16;
    private const string Host = "dg";
    private const string Refused = "direct link upgrade refused";

    public static Task<WebSocket> ConnectAsync(
        Stream stream,
        string path,
        CancellationToken cancellationToken
    ) =>
        WebSocketHandshake.ConnectAsync(
            stream,
            Host,
            path,
            RelayTimings.KeepAlive,
            RelayTimings.PingWithin,
            cancellationToken
        );

    public static async Task<WebSocket> AcceptAsync(
        Stream stream,
        string path,
        CancellationToken cancellationToken
    )
    {
        var head = await WebSocketHandshake
            .ReadHeadAsync(stream, cancellationToken)
            .ConfigureAwait(false);
        return await WebSocketHandshake
            .AcceptAsync(
                stream,
                KeyOf(head, path),
                RelayTimings.KeepAlive,
                RelayTimings.PingWithin,
                cancellationToken
            )
            .ConfigureAwait(false);
    }

    private static string KeyOf(string head, string path)
    {
        var lines = head.Split("\r\n");
        var isBound = CryptographicOperations.FixedTimeEquals(
            Encoding.Latin1.GetBytes(lines[0]),
            Encoding.Latin1.GetBytes($"GET {path} HTTP/1.1")
        );
        if (!isBound)
            throw new WebSocketException(Refused);
        Dictionary<string, string> headers = new(StringComparer.OrdinalIgnoreCase);
        foreach (var line in lines.AsSpan(1))
        {
            if (line.Split(':', 2) is not [var name, var value] || !headers.TryAdd(name, value.Trim()))
                throw new WebSocketException(Refused);
        }
        var key = headers.GetValueOrDefault("Sec-WebSocket-Key");
        var upgrade = headers.GetValueOrDefault("Upgrade");
        var version = headers.GetValueOrDefault("Sec-WebSocket-Version");
        return headers.ContainsKey("Host")
            && HasUpgradeToken(headers.GetValueOrDefault("Connection"))
            && WebSocketHandshake.IsValidRequest(key, upgrade, version)
            && IsNonce(key!)
            ? key!
            : throw new WebSocketException(Refused);
    }

    private static bool HasUpgradeToken(string? connection) =>
        connection is not null
        && connection
            .Split(',', StringSplitOptions.TrimEntries)
            .Contains("Upgrade", StringComparer.OrdinalIgnoreCase);

    private static bool IsNonce(string key)
    {
        Span<byte> nonce = stackalloc byte[NonceBytes];
        return Convert.TryFromBase64String(key, nonce, out var written) && written == NonceBytes;
    }
}
