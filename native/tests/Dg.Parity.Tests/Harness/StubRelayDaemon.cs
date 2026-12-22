using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace Dg.Parity.Tests.Harness;

internal sealed record StubRequest(
    string Operation,
    string? Name,
    string? Prefix,
    string? SessionId,
    string? SessionToken,
    string? GrantPrefix
);

internal sealed class StubRelayDaemon : IAsyncDisposable
{
    private const string NumberKeyName = "phone-friend/default/nostr-key";

    private readonly HttpListener _listener = new();
    private readonly CancellationTokenSource _stop = new();
    private readonly Task _loop;
    private readonly Lock _gate = new();
    private readonly Dictionary<string, string> _stored = new(StringComparer.Ordinal);
    private readonly List<StubRequest> _requests = [];
    private int _served;

    public StubRelayDaemon()
    {
        using var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        Port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();
        _listener.Prefixes.Add($"http://127.0.0.1:{Port}/");
        _listener.Start();
        _loop = Task.Run(AcceptAsync);
    }

    public int Port { get; }

    public string Url => $"ws://127.0.0.1:{Port}";

    public string Nsec { get; set; } = "";

    public string? Wrap { get; set; }

    public IReadOnlyList<StubRequest> Requests
    {
        get
        {
            lock (_gate)
                return [.. _requests];
        }
    }

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        _listener.Abort();
        try
        {
            await _loop;
        }
        catch (Exception e) when (e is HttpListenerException or ObjectDisposedException) { }
        _stop.Dispose();
    }

    private async Task AcceptAsync()
    {
        while (!_stop.IsCancellationRequested)
        {
            HttpListenerContext context;
            try
            {
                context = await _listener.GetContextAsync();
            }
            catch (Exception e) when (e is HttpListenerException or ObjectDisposedException or InvalidOperationException)
            {
                return;
            }
            _ = Task.Run(() => ServeAsync(context));
        }
    }

    private async Task ServeAsync(HttpListenerContext context)
    {
        try
        {
            if (context.Request.Url?.AbsolutePath == "/healthz")
            {
                await context.Response.OutputStream.WriteAsync("{\"instanceId\":\"e2e\"}"u8.ToArray());
                context.Response.Close();
                return;
            }
            if (!context.Request.IsWebSocketRequest)
            {
                context.Response.StatusCode = 426;
                context.Response.Close();
                return;
            }
            var caller = new Caller(
                context.Request.Headers["X-Dg-Session-Id"],
                context.Request.Headers["X-Dg-Session-Token"],
                context.Request.Headers["X-Dg-Grant-Prefix"]
            );
            var accepted = await context.AcceptWebSocketAsync(null);
            await PumpAsync(accepted.WebSocket, caller);
        }
        catch (Exception e) when (e is HttpListenerException or WebSocketException or ObjectDisposedException or OperationCanceledException) { }
    }

    private async Task PumpAsync(WebSocket socket, Caller caller)
    {
        var buffer = new byte[16 * 1024];
        using var message = new MemoryStream();
        while (socket.State == WebSocketState.Open)
        {
            message.SetLength(0);
            WebSocketReceiveResult received;
            do
            {
                received = await socket.ReceiveAsync(buffer, _stop.Token);
                if (received.MessageType == WebSocketMessageType.Close)
                    return;
                message.Write(buffer, 0, received.Count);
            } while (!received.EndOfMessage);
            using var document = JsonDocument.Parse(message.ToArray());
            foreach (var reply in Replies(document.RootElement, caller))
                await socket.SendAsync(Encoding.UTF8.GetBytes(reply), WebSocketMessageType.Text, true, _stop.Token);
        }
    }

    private IEnumerable<string> Replies(JsonElement frame, Caller caller)
    {
        if (frame.ValueKind == JsonValueKind.Array)
        {
            var verb = frame[0].GetString();
            if (verb == "REQ")
            {
                var sub = frame[1].GetString()!;
                if (Wrap is { } wrap && Interlocked.Exchange(ref _served, 1) == 0)
                    yield return $"[\"EVENT\",\"{sub}\",{wrap}]";
                yield return $"[\"EOSE\",\"{sub}\"]";
            }
            else if (verb == "EVENT")
            {
                yield return $"[\"OK\",\"{frame[1].GetProperty("id").GetString()}\",true,\"\"]";
            }
            yield break;
        }
        if (frame.TryGetProperty("type", out var type) && type.GetString() == "cli-credentials-request")
        {
            var operation = frame.GetProperty("operation").GetString()!;
            var name = Text(frame, "name");
            var prefix = Text(frame, "prefix");
            var value = Answer(operation, name, prefix, Text(frame, "value"), caller);
            yield return $"{{\"type\":\"cli-credentials-result\",\"sessionId\":\"{caller.SessionId}\",\"requestId\":\"{frame.GetProperty("requestId").GetString()}\",\"ok\":true,\"value\":{value}}}";
        }
    }

    private string Answer(string operation, string? name, string? prefix, string? value, Caller caller)
    {
        lock (_gate)
        {
            _requests.Add(new StubRequest(operation, name, prefix, caller.SessionId, caller.SessionToken, caller.GrantPrefix));
            switch (operation)
            {
                case "list":
                    return $"[{string.Join(",", _stored.Keys.Select(static key => $"{{\"name\":\"{key}\"}}"))}]";
                case "get" when name == NumberKeyName:
                    return $"{{\"value\":\"{Nsec}\"}}";
                case "get":
                    return name is not null && _stored.TryGetValue(name, out var found) ? $"{{\"value\":\"{found}\"}}" : "null";
                case "set":
                    _stored[name!] = value!;
                    return "null";
                case "grant":
                    return $"{{\"prefix\":\"{prefix}\",\"path\":\"/stub\"}}";
                case "delete":
                    return _stored.Remove(name!) ? "true" : "false";
                default:
                    return "null";
            }
        }
    }

    private static string? Text(JsonElement frame, string property) =>
        frame.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;

    private sealed record Caller(string? SessionId, string? SessionToken, string? GrantPrefix);
}
