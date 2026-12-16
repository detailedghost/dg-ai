using System.Buffers;
using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using Dg.Core.Credentials;
using Dg.Daemon.Log;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Host;

public sealed class SocketHost(DaemonLogger? logger = null) : IHttpHost
{
    private const int MaxHeadBytes = 16 * 1024;
    private const long MaxBodyBytes = ChatFormat.MaxAssetBytes;
    private const int Backlog = 32;
    private const int MaxConnections = 64;
    private const int MaxDrainBytes = 64 * 1024;
    private const long MaxBodyDrainBytes = MaxBodyBytes + MaxDrainBytes;
    private const int InitialBodyBytes = 64 * 1024;
    private const string WebSocketGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static readonly byte[] HeadEnd = "\r\n\r\n"u8.ToArray();
    private static readonly TimeSpan ReadDeadline = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan DrainDeadline = TimeSpan.FromMilliseconds(250);
    private static readonly TimeSpan BodyDrainDeadline = TimeSpan.FromSeconds(2);
    private static readonly TimeSpan AcceptRetryDelay = TimeSpan.FromMilliseconds(50);

    public static TimeSpan WebSocketIdleTimeout { get; } = TimeSpan.FromSeconds(120);

    public static TimeSpan WebSocketPingInterval { get; } = TimeSpan.FromSeconds(104);

    private readonly ConcurrentDictionary<Task, byte> _connections = new();
    private Socket? _listener;
    private int _httpInFlight;

    public void Bind(int port)
    {
        var listener = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        try
        {
            listener.Bind(new IPEndPoint(IPAddress.Loopback, port));
            listener.Listen(Backlog);
        }
        catch
        {
            listener.Dispose();
            throw;
        }
        _listener = listener;
    }

    public async Task ServeAsync(IDaemonHandler handler, CancellationToken ct)
    {
        var listener = _listener ?? throw new InvalidOperationException("Bind the host before it serves.");
        try
        {
            while (!ct.IsCancellationRequested)
            {
                Socket client;
                try
                {
                    client = await listener.AcceptAsync(ct).ConfigureAwait(false);
                }
                catch (Exception ex) when (ex is OperationCanceledException or ObjectDisposedException)
                {
                    return;
                }
                catch (SocketException)
                {
                    await Task.Delay(AcceptRetryDelay, ct).ConfigureAwait(false);
                    continue;
                }
                if (Volatile.Read(ref _httpInFlight) >= MaxConnections || !TryTune(client))
                {
                    client.Dispose();
                    continue;
                }
                Interlocked.Increment(ref _httpInFlight);
                var connection = ServeConnectionAsync(client, handler, ct);
                _connections[connection] = 0;
                _ = connection.ContinueWith(
                    done => _connections.TryRemove(done, out _),
                    CancellationToken.None,
                    TaskContinuationOptions.ExecuteSynchronously,
                    TaskScheduler.Default
                );
            }
        }
        catch (OperationCanceledException) { }
        finally
        {
            try
            {
                await Task.WhenAll(_connections.Keys).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                Note($"connection tasks ended with a fault: {ex.GetType().Name}: {ex.Message}");
            }
        }
    }

    private static bool TryTune(Socket client)
    {
        try
        {
            client.NoDelay = true;
            return true;
        }
        catch (Exception ex) when (ex is SocketException or ObjectDisposedException)
        {
            return false;
        }
    }

    public ValueTask DisposeAsync()
    {
        _listener?.Dispose();
        _listener = null;
        return ValueTask.CompletedTask;
    }

    private async Task ServeConnectionAsync(Socket client, IDaemonHandler handler, CancellationToken ct)
    {
        await using var stream = new NetworkStream(client, ownsSocket: true);
        var admitted = true;
        try
        {
            ReadResult? read;
            using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct))
            {
                deadline.CancelAfter(ReadDeadline);
                read = await ReadRequestAsync(stream, deadline.Token).ConfigureAwait(false);
            }
            if (read is null)
                return;
            if (read.Value.Failure is { } failure)
            {
                await WriteAsync(stream, failure, ct).ConfigureAwait(false);
                await DrainAsync(client, stream, MaxDrainBytes, DrainDeadline).ConfigureAwait(false);
                return;
            }
            var request = read.Value.Request!;
            var response = await RespondAsync(handler, request, ct).ConfigureAwait(false);
            if (request.BodySource is ChunkedBody { Malformed: true })
                response = ChunkedBody.Refusal;
            if (!response.UpgradeToWebSocket)
            {
                await WriteAsync(stream, response, ct).ConfigureAwait(false);
                if (DrainOf(request.BodySource) is { Bytes: > 0 } drain)
                    await DrainAsync(client, stream, drain.Bytes, drain.Budget).ConfigureAwait(false);
                return;
            }
            admitted = false;
            Interlocked.Decrement(ref _httpInFlight);
            await UpgradeAsync(stream, handler, request, ct).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is OperationCanceledException or ObjectDisposedException) { }
        catch (Exception ex) when (ex is IOException or SocketException or WebSocketException or InvalidOperationException)
        {
            Note($"connection fault: {ex.GetType().Name}: {ex.Message}");
        }
        finally
        {
            if (admitted)
                Interlocked.Decrement(ref _httpInFlight);
        }
    }

    private void Note(string text) => logger?.Warn(text);

    private static (long Bytes, TimeSpan Budget) DrainOf(IRequestBody? body) =>
        body switch
        {
            StreamBody { Taken: false } unread => (Math.Min(unread.Unread, MaxBodyDrainBytes), BodyDrainDeadline),
            ChunkedBody { Malformed: true } => (MaxDrainBytes, DrainDeadline),
            ChunkedBody { Complete: false } => (MaxBodyDrainBytes, BodyDrainDeadline),
            _ => (0, TimeSpan.Zero),
        };

    private static async Task DrainAsync(Socket client, Stream stream, long limit, TimeSpan budget)
    {
        var buffer = ArrayPool<byte>.Shared.Rent(4096);
        try
        {
            client.Shutdown(SocketShutdown.Send);
            using var deadline = new CancellationTokenSource(budget);
            long total = 0;
            int read;
            while (total < limit && (read = await stream.ReadAsync(buffer, deadline.Token).ConfigureAwait(false)) > 0)
                total += read;
        }
        catch (Exception ex) when (ex is IOException or SocketException or OperationCanceledException or ObjectDisposedException) { }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }

    private async Task<DaemonResponse> RespondAsync(IDaemonHandler handler, DaemonRequest request, CancellationToken ct)
    {
        try
        {
            return await handler.HandleAsync(request, ct).ConfigureAwait(false);
        }
        catch (Exception) when (request.BodySource is ChunkedBody { Malformed: true })
        {
            return ChunkedBody.Refusal;
        }
        catch (Exception ex) when (ex is not OperationCanceledException and not OutOfMemoryException)
        {
            logger?.Error($"unhandled request error: {ex.Message.ReplaceLineEndings(" ")}");
            return DaemonResponse.InternalError;
        }
    }

    private static async Task UpgradeAsync(Stream stream, IDaemonHandler handler, DaemonRequest request, CancellationToken ct)
    {
        if (
            request.Header("Sec-WebSocket-Key") is not { Length: > 0 } key
            || !string.Equals(request.Header("Upgrade"), "websocket", StringComparison.OrdinalIgnoreCase)
            || request.Header("Sec-WebSocket-Version") != "13"
        )
        {
            await WriteAsync(stream, DaemonResponse.Text(400, "bad websocket handshake"), ct).ConfigureAwait(false);
            return;
        }
        var accept = Convert.ToBase64String(SHA1.HashData(Encoding.ASCII.GetBytes(key + WebSocketGuid)));
        var head = $"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n";
        await stream.WriteAsync(Encoding.ASCII.GetBytes(head), ct).ConfigureAwait(false);
        using var socket = WebSocket.CreateFromStream(
            stream,
            new WebSocketCreationOptions
            {
                IsServer = true,
                KeepAliveInterval = WebSocketPingInterval,
                KeepAliveTimeout = WebSocketIdleTimeout - WebSocketPingInterval,
            }
        );
        await handler.OnSocketAsync(request, new WebSocketAdapter(socket), ct).ConfigureAwait(false);
    }

    private readonly record struct ReadResult(DaemonRequest? Request, DaemonResponse? Failure);

    private static async Task<ReadResult?> ReadRequestAsync(Stream stream, CancellationToken ct)
    {
        var buffer = ArrayPool<byte>.Shared.Rent(MaxHeadBytes);
        try
        {
            var filled = 0;
            int headEnd;
            while ((headEnd = buffer.AsSpan(0, filled).IndexOf(HeadEnd)) < 0)
            {
                if (filled == MaxHeadBytes)
                    return new ReadResult(null, DaemonResponse.Text(431, "request head too large"));
                var read = await stream.ReadAsync(buffer.AsMemory(filled, MaxHeadBytes - filled), ct).ConfigureAwait(false);
                if (read == 0)
                    return null;
                filled += read;
            }
            if (!TryParseHead(Encoding.Latin1.GetString(buffer, 0, headEnd), out var request))
                return new ReadResult(null, DaemonResponse.Text(400, "malformed request"));
            var bodyStart = headEnd + HeadEnd.Length;
            return WithBody(request, stream, buffer.AsMemory(bodyStart, filled - bodyStart));
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
        }
    }

    private static ReadResult WithBody(DaemonRequest head, Stream stream, ReadOnlyMemory<byte> already)
    {
        var declared = head.Header("Content-Length");
        if (head.Header("Transfer-Encoding") is { } coding)
        {
            if (declared is not null)
                return new ReadResult(null, DaemonResponse.Text(400, "content-length with transfer-encoding"));
            if (!string.Equals(coding, "chunked", StringComparison.OrdinalIgnoreCase))
                return new ReadResult(null, DaemonResponse.Text(400, "unsupported transfer-encoding"));
            return new ReadResult(head with { BodySource = new ChunkedBody(stream, already.ToArray(), ReadDeadline) }, null);
        }
        long length = 0;
        if (declared is not null && !long.TryParse(declared, NumberStyles.None, CultureInfo.InvariantCulture, out length))
            return new ReadResult(null, DaemonResponse.Text(400, "bad content-length"));
        if (length == 0)
            return new ReadResult(head, null);
        var buffered = already.Span[..(int)Math.Min(already.Length, length)].ToArray();
        return new ReadResult(head with { BodySource = new StreamBody(stream, buffered, length) }, null);
    }

    private sealed class StreamBody(Stream stream, byte[] buffered, long length) : IRequestBody
    {
        private int _taken;

        public bool Taken => Volatile.Read(ref _taken) != 0;

        public long Unread => length - buffered.Length;

        public async ValueTask<BodyRead> ReadAsync(long cap, int headroom, CancellationToken ct)
        {
            if (length > cap || length > Array.MaxLength - headroom)
                return BodyRead.Over;
            if (Interlocked.Exchange(ref _taken, 1) != 0)
                throw new InvalidOperationException("the request body was read already");
            var body = headroom > 0
                ? new byte[headroom + length]
                : new byte[(int)Math.Min(length, Math.Max(buffered.Length, InitialBodyBytes))];
            buffered.CopyTo(body, headroom);
            var end = headroom + length;
            var filled = headroom + buffered.Length;
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
            deadline.CancelAfter(ReadDeadline);
            while (filled < end)
            {
                if (filled == body.Length)
                    Array.Resize(ref body, (int)Math.Min(end, body.Length * 2L));
                var read = await stream.ReadAsync(body.AsMemory(filled), deadline.Token).ConfigureAwait(false);
                if (read == 0)
                    throw new EndOfStreamException();
                filled += read;
            }
            return new BodyRead(body, false);
        }
    }

    private static bool TryParseHead(string head, out DaemonRequest request)
    {
        request = null!;
        var lines = head.Split("\r\n");
        var requestLine = lines[0].Split(' ');
        if (requestLine.Length != 3 || !requestLine[2].StartsWith("HTTP/1.", StringComparison.Ordinal))
            return false;
        var headers = new Dictionary<string, string>(lines.Length, StringComparer.OrdinalIgnoreCase);
        for (var i = 1; i < lines.Length; i++)
        {
            var colon = lines[i].IndexOf(':');
            if (colon < 1)
                return false;
            var name = lines[i][..colon];
            var value = lines[i][(colon + 1)..].Trim();
            headers[name] = headers.TryGetValue(name, out var previous) ? $"{previous}, {value}" : value;
        }
        var target = requestLine[1];
        var query = target.IndexOf('?');
        var token = headers.Remove(CliWire.SessionTokenHeader, out var sessionToken) ? new Secret(sessionToken) : null;
        request = new DaemonRequest(
            requestLine[0],
            query < 0 ? target : target[..query],
            headers,
            ReadOnlyMemory<byte>.Empty
        )
        {
            Query = query < 0 ? "" : target[(query + 1)..],
            SessionToken = token,
        };
        return true;
    }

    private static async Task WriteAsync(Stream stream, DaemonResponse response, CancellationToken ct)
    {
        var head = new StringBuilder(128)
            .Append("HTTP/1.1 ")
            .Append(response.Status)
            .Append(' ')
            .Append(Reason(response.Status))
            .Append("\r\nConnection: close\r\n");
        if (response.ContentType.Length > 0)
            head.Append("Content-Type: ").Append(response.ContentType).Append("\r\n");
        if (response.NoSniff)
            head.Append("X-Content-Type-Options: nosniff\r\n");
        foreach (var (name, value) in response.Headers)
            head.Append(name).Append(": ").Append(value).Append("\r\n");
        if (response.Status != 204)
            head.Append("Content-Length: ").Append(response.Body.Length).Append("\r\n");
        head.Append("\r\n");
        await stream.WriteAsync(Encoding.Latin1.GetBytes(head.ToString()), ct).ConfigureAwait(false);
        if (response.Body.Length > 0)
            await stream.WriteAsync(response.Body, ct).ConfigureAwait(false);
        await stream.FlushAsync(ct).ConfigureAwait(false);
    }

    private static string Reason(int status) =>
        status switch
        {
            101 => "Switching Protocols",
            200 => "OK",
            204 => "No Content",
            400 => "Bad Request",
            401 => "Unauthorized",
            403 => "Forbidden",
            404 => "Not Found",
            413 => "Payload Too Large",
            415 => "Unsupported Media Type",
            429 => "Too Many Requests",
            431 => "Request Header Fields Too Large",
            _ => "Internal Server Error",
        };
}
