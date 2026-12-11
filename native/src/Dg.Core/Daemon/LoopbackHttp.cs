using System.Buffers;
using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text;

namespace Dg.Core.Daemon;

internal sealed class LoopbackHttp : ILoopbackHttp
{
    private const int MaxResponseBytes = 1 << 20;
    private static readonly byte[] HeadEnd = "\r\n\r\n"u8.ToArray();

    public async Task<LoopbackResponse> GetAsync(
        int port,
        string path,
        string hostHeader,
        TimeSpan timeout,
        CancellationToken cancellationToken
    )
    {
        using var budget = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        budget.CancelAfter(timeout);
        var token = budget.Token;
        using var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        await socket.ConnectAsync(new IPEndPoint(IPAddress.Loopback, port), token).ConfigureAwait(false);
        var request = Encoding.ASCII.GetBytes($"GET {path} HTTP/1.1\r\nHost: {hostHeader}\r\nConnection: close\r\n\r\n");
        await socket.SendAsync(request, token).ConfigureAwait(false);
        var received = new ArrayBufferWriter<byte>();
        var headEnd = -1;
        var bodyLength = -1;
        while (received.WrittenCount < MaxResponseBytes)
        {
            var read = await socket.ReceiveAsync(received.GetMemory(1024), token).ConfigureAwait(false);
            if (read == 0)
                break;
            received.Advance(read);
            if (headEnd < 0 && received.WrittenSpan.IndexOf(HeadEnd) is var found and >= 0)
            {
                headEnd = found + HeadEnd.Length;
                bodyLength = ContentLength(received.WrittenSpan[..headEnd]);
            }
            if (headEnd >= 0 && bodyLength >= 0 && received.WrittenCount - headEnd >= bodyLength)
                break;
        }
        return Parse(received.WrittenMemory, headEnd, bodyLength);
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
