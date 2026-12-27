using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;

namespace Dg.Phone.Tests.Keys;

internal sealed class FakeDaemon : IAsyncDisposable
{
    private readonly HttpListener _listener = new();
    private readonly CancellationTokenSource _stop = new();
    private readonly Task _loop;

    public FakeDaemon()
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

    public string InstanceId { get; set; } = "instance-1";

    public bool Healthy { get; set; } = true;

    public string? HealthRedirect { get; set; }

    public bool RejectUpgrade { get; set; }

    public bool CloseWithoutReply { get; set; }

    public bool NeverReply { get; set; }

    public Func<string, (int Status, string Body)>? LocalSessions { get; set; }

    public bool LocalHangs { get; set; }

    public string? LocalRedirect { get; set; }

    public List<(string Query, string? Owner)> LocalRequests { get; } = [];

    public Func<JsonElement, string[]> Replies { get; set; } = _ => [];

    public Dictionary<string, string> Headers { get; } = [];

    public string? Frame { get; private set; }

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
            catch (Exception e)
                when (e
                        is HttpListenerException
                            or ObjectDisposedException
                            or InvalidOperationException
                )
            {
                return;
            }
            _ = Task.Run(() => HandleAsync(context));
        }
    }

    private async Task HandleAsync(HttpListenerContext context)
    {
        try
        {
            if (context.Request.Url?.AbsolutePath == "/healthz" && HealthRedirect is not null)
            {
                context.Response.StatusCode = 302;
                context.Response.Headers["Location"] = HealthRedirect;
                context.Response.Close();
                return;
            }
            if (context.Request.Url?.AbsolutePath == "/healthz")
            {
                context.Response.StatusCode = Healthy ? 200 : 503;
                var body = Encoding.UTF8.GetBytes($"{{\"instanceId\":\"{InstanceId}\"}}");
                await context.Response.OutputStream.WriteAsync(body);
                context.Response.Close();
                return;
            }
            if (context.Request.Url?.AbsolutePath == "/sessions/local")
            {
                lock (LocalRequests)
                    LocalRequests.Add((context.Request.Url.Query, context.Request.Headers["X-Dg-Owner-Token"]));
                if (LocalHangs)
                {
                    await Task.Delay(Timeout.Infinite, _stop.Token);
                    return;
                }
                if (LocalRedirect is not null)
                {
                    context.Response.StatusCode = 307;
                    context.Response.Headers["Location"] = LocalRedirect;
                    context.Response.Close();
                    return;
                }
                var (status, text) = LocalSessions?.Invoke(context.Request.Url.Query) ?? (404, "");
                context.Response.StatusCode = status;
                await context.Response.OutputStream.WriteAsync(Encoding.UTF8.GetBytes(text));
                context.Response.Close();
                return;
            }
            if (RejectUpgrade || !context.Request.IsWebSocketRequest)
            {
                context.Response.StatusCode = 401;
                context.Response.Close();
                return;
            }
            foreach (var name in context.Request.Headers.AllKeys)
            {
                if (name is not null)
                    Headers[name] = context.Request.Headers[name] ?? "";
            }
            var accepted = await context.AcceptWebSocketAsync(null);
            await ServeAsync(accepted.WebSocket);
        }
        catch (Exception e)
            when (e
                    is HttpListenerException
                        or WebSocketException
                        or ObjectDisposedException
                        or OperationCanceledException
            ) { }
    }

    private async Task ServeAsync(WebSocket socket)
    {
        var buffer = new byte[8192];
        using var message = new MemoryStream();
        WebSocketReceiveResult received;
        do
        {
            received = await socket.ReceiveAsync(buffer, _stop.Token);
            if (received.MessageType == WebSocketMessageType.Close)
                return;
            message.Write(buffer, 0, received.Count);
        } while (!received.EndOfMessage);
        Frame = Encoding.UTF8.GetString(message.ToArray());
        if (CloseWithoutReply)
        {
            await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, null, _stop.Token);
            return;
        }
        if (NeverReply)
        {
            await Task.Delay(Timeout.Infinite, _stop.Token);
            return;
        }
        using var document = JsonDocument.Parse(Frame);
        foreach (var reply in Replies(document.RootElement))
            await socket.SendAsync(
                Encoding.UTF8.GetBytes(reply),
                WebSocketMessageType.Text,
                true,
                _stop.Token
            );
        while (socket.State == WebSocketState.Open)
        {
            received = await socket.ReceiveAsync(buffer, _stop.Token);
            if (received.MessageType == WebSocketMessageType.Close)
                break;
        }
    }
}
