using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;

namespace Dg.Core.Transport.WebSockets;

public static class WebSocketHandshake
{
    private const string Guid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private const int MaxHeadBytes = 8192;

    public static bool IsValidRequest(string? key, string? upgrade, string? version) =>
        key is { Length: > 0 }
        && string.Equals(upgrade, "websocket", StringComparison.OrdinalIgnoreCase)
        && version == "13";

    public static string ComputeAccept(string key) => Convert.ToBase64String(SHA1.HashData(Encoding.ASCII.GetBytes(key + Guid)));

    public static async Task<WebSocket> AcceptAsync(Stream stream, string key, TimeSpan keepAliveInterval, TimeSpan keepAliveTimeout, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(stream);
        ArgumentException.ThrowIfNullOrEmpty(key);
        var head = $"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {ComputeAccept(key)}\r\n\r\n";
        await stream.WriteAsync(Encoding.ASCII.GetBytes(head), ct).ConfigureAwait(false);
        await stream.FlushAsync(ct).ConfigureAwait(false);
        return WebSocket.CreateFromStream(
            stream,
            new WebSocketCreationOptions
            {
                IsServer = true,
                KeepAliveInterval = keepAliveInterval,
                KeepAliveTimeout = keepAliveTimeout,
            }
        );
    }

    public static Task<WebSocket> ConnectAsync(Stream stream, string host, string path, CancellationToken ct) =>
        ConnectAsync(stream, host, path, TimeSpan.Zero, Timeout.InfiniteTimeSpan, ct);

    public static async Task<WebSocket> ConnectAsync(
        Stream stream,
        string host,
        string path,
        TimeSpan keepAliveInterval,
        TimeSpan keepAliveTimeout,
        CancellationToken ct
    )
    {
        ArgumentNullException.ThrowIfNull(stream);
        ArgumentException.ThrowIfNullOrEmpty(host);
        ArgumentException.ThrowIfNullOrEmpty(path);
        if (host.Any(c => c <= ' ' || c >= 0x7f) || path[0] != '/' || path.Any(c => c <= ' ' || c >= 0x7f))
            throw new ArgumentException("host or path is not a valid request target");
        var key = Convert.ToBase64String(RandomNumberGenerator.GetBytes(16));
        var request = $"GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n";
        await stream.WriteAsync(Encoding.ASCII.GetBytes(request), ct).ConfigureAwait(false);
        await stream.FlushAsync(ct).ConfigureAwait(false);

        var head = await ReadHeadAsync(stream, ct).ConfigureAwait(false);
        var lines = head.Split("\r\n");
        if (lines[0].Split(' ', 3) is not ["HTTP/1.1", "101", ..])
            throw new WebSocketException("websocket upgrade refused");
        string? accept = null;
        string? upgrade = null;
        var connectionUpgrade = false;
        foreach (var line in lines.AsSpan(1))
        {
            if (line.Split(':', 2) is not [var name, var value])
                continue;
            value = value.Trim();
            if (name.Equals("Sec-WebSocket-Accept", StringComparison.OrdinalIgnoreCase))
                {
                    if (accept is not null)
                        throw new WebSocketException("duplicate websocket accept header");
                    accept = value;
                }
            else if (name.Equals("Upgrade", StringComparison.OrdinalIgnoreCase))
                upgrade = value;
            else if (name.Equals("Sec-WebSocket-Extensions", StringComparison.OrdinalIgnoreCase) || name.Equals("Sec-WebSocket-Protocol", StringComparison.OrdinalIgnoreCase))
                throw new WebSocketException("websocket negotiation was not requested");
            else if (name.Equals("Connection", StringComparison.OrdinalIgnoreCase))
                connectionUpgrade |= value.Split(',', StringSplitOptions.TrimEntries).Contains("Upgrade", StringComparer.OrdinalIgnoreCase);
        }
        if (!string.Equals(upgrade, "websocket", StringComparison.OrdinalIgnoreCase) || !connectionUpgrade)
            throw new WebSocketException("websocket upgrade headers missing");
        if (!string.Equals(accept, ComputeAccept(key), StringComparison.Ordinal))
            throw new WebSocketException("websocket accept hash mismatch");
        return WebSocket.CreateFromStream(
            stream,
            new WebSocketCreationOptions
            {
                IsServer = false,
                KeepAliveInterval = keepAliveInterval,
                KeepAliveTimeout = keepAliveTimeout,
            }
        );
    }

    /// <summary>Reads one HTTP head, without its blank line, and no byte after it.</summary>
    public static async Task<string> ReadHeadAsync(Stream stream, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(stream);
        var buffer = new byte[MaxHeadBytes];
        var one = new byte[1];
        var filled = 0;
        while (filled < buffer.Length)
        {
            if (await stream.ReadAsync(one, ct).ConfigureAwait(false) == 0)
                throw new WebSocketException("websocket handshake ended early");
            buffer[filled++] = one[0];
            if (filled >= 4 && buffer.AsSpan(filled - 4, 4).SequenceEqual("\r\n\r\n"u8))
                return Encoding.Latin1.GetString(buffer, 0, filled - 4);
        }
        throw new WebSocketException("websocket handshake head too large");
    }
}
