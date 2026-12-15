using System.Buffers;
using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text;

namespace Dg.Core.Daemon;

public sealed class LoopbackHttp : ILoopbackHttp
{
    public static LoopbackHttp Shared { get; } = new();

    private const int MaxUnsizedResponseBytes = 1 << 20;
    private const int MaxSizedResponseBytes = 64 << 20;
    private static readonly byte[] HeadEnd = "\r\n\r\n"u8.ToArray();

    public Task<LoopbackResponse> GetAsync(
        int port,
        string path,
        string hostHeader,
        TimeSpan timeout,
        CancellationToken cancellationToken
    ) => SendAsync(port, "GET", path, hostHeader, [], timeout, cancellationToken);

    public async Task<LoopbackResponse> SendAsync(
        int port,
        string method,
        string path,
        string hostHeader,
        IReadOnlyList<KeyValuePair<string, string>> headers,
        TimeSpan timeout,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(headers);
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        budget.CancelAfter(timeout);
        var token = budget.Token;
        using var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        await socket.ConnectAsync(new IPEndPoint(IPAddress.Loopback, port), token).ConfigureAwait(false);
        var request = Encoding.ASCII.GetBytes(RequestHead(method, path, hostHeader, headers));
        await socket.SendAsync(request, token).ConfigureAwait(false);
        var received = new ArrayBufferWriter<byte>();
        var headEnd = -1;
        var bodyLength = -1;
        while (bodyLength >= 0 || received.WrittenCount < MaxUnsizedResponseBytes)
        {
            var memory = received.GetMemory(1024);
            if (bodyLength < 0)
                memory = memory[..Math.Min(memory.Length, MaxUnsizedResponseBytes - received.WrittenCount)];
            var read = await socket.ReceiveAsync(memory, token).ConfigureAwait(false);
            if (read == 0)
                break;
            received.Advance(read);
            if (headEnd < 0 && received.WrittenSpan.IndexOf(HeadEnd) is var found and >= 0)
            {
                headEnd = found + HeadEnd.Length;
                bodyLength = ContentLength(received.WrittenSpan[..headEnd]);
                if (bodyLength > MaxSizedResponseBytes)
                    throw new IOException("the loopback answer is larger than the limit");
            }
            if (headEnd >= 0 && bodyLength >= 0 && received.WrittenCount - headEnd >= bodyLength)
                break;
        }
        return Parse(received.WrittenMemory, headEnd, bodyLength);
    }

    private static string RequestHead(string method, string path, string hostHeader, IReadOnlyList<KeyValuePair<string, string>> headers)
    {
        var head = new StringBuilder($"{method} {path} HTTP/1.1\r\nHost: {hostHeader}\r\n");
        foreach (var (name, value) in headers)
            head.Append(name).Append(": ").Append(value).Append("\r\n");
        if (method != "GET")
            head.Append("Content-Length: 0\r\n");
        return head.Append("Connection: close\r\n\r\n").ToString();
    }

    private static LoopbackResponse Parse(ReadOnlyMemory<byte> bytes, int headEnd, int bodyLength)
    {
        if (headEnd < 0)
            throw new IOException("the loopback answer has no header end");
        var head = Encoding.ASCII.GetString(bytes.Span[..headEnd]);
        var space = head.IndexOf(' ', StringComparison.Ordinal);
        if (
            space < 0
            || head.Length < space + 4
            || !int.TryParse(head.AsSpan(space + 1, 3), NumberStyles.None, CultureInfo.InvariantCulture, out var status)
        )
            throw new IOException("the loopback answer has no status line");
        var body = bytes[headEnd..];
        return new LoopbackResponse(status, bodyLength >= 0 && body.Length > bodyLength ? body[..bodyLength] : body);
    }

    private static int ContentLength(ReadOnlySpan<byte> head)
    {
        foreach (var line in Encoding.ASCII.GetString(head).Split("\r\n"))
        {
            if (
                line.StartsWith("content-length:", StringComparison.OrdinalIgnoreCase)
                && int.TryParse(line.AsSpan(15).Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out var length)
            )
                return length;
        }
        return -1;
    }
}
