using System.Net;
using System.Net.Sockets;
using System.Text;

namespace Dg.Daemon.Tests.Commands;

internal sealed record StubRequest(string Method, string Path, IReadOnlyDictionary<string, string> Headers);

internal sealed record StubReply(int Status, string Body);

internal sealed class StubDaemon : IDisposable
{
    private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
    private readonly Func<StubRequest, StubReply> _handler;
    private readonly List<StubRequest> _requests = [];
    private readonly CancellationTokenSource _stop = new();
    private readonly Task _accepting;

    public StubDaemon(Func<StubRequest, StubReply> handler)
    {
        _handler = handler;
        _listener.Start();
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        _accepting = Task.Run(AcceptAsync);
    }

    public int Port { get; }

    public IReadOnlyList<StubRequest> Requests
    {
        get
        {
            lock (_requests)
                return [.. _requests];
        }
    }

    public static int ClosedPort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    public static StubDaemon Healthy(string instanceId, Func<StubRequest, StubReply?>? others = null) =>
        new(request =>
            request.Path == "/healthz"
                ? new StubReply(200, $$"""{"instanceId":"{{instanceId}}"}""")
                : others?.Invoke(request) ?? new StubReply(404, "{}"));

    public void Dispose()
    {
        _stop.Cancel();
        _listener.Stop();
        try
        {
            _accepting.Wait(TimeSpan.FromSeconds(5));
        }
        catch (AggregateException) { }
        _stop.Dispose();
    }

    private async Task AcceptAsync()
    {
        while (!_stop.IsCancellationRequested)
        {
            Socket socket;
            try
            {
                socket = await _listener.AcceptSocketAsync(_stop.Token);
            }
            catch (Exception ex) when (ex is OperationCanceledException or ObjectDisposedException or SocketException)
            {
                return;
            }
            _ = Task.Run(() => ServeAsync(socket));
        }
    }

    private async Task ServeAsync(Socket socket)
    {
        using var held = socket;
        var received = new List<byte>();
        var buffer = new byte[4096];
        while (!Encoding.ASCII.GetString([.. received]).Contains("\r\n\r\n", StringComparison.Ordinal))
        {
            var read = await socket.ReceiveAsync(buffer, _stop.Token);
            if (read == 0)
                return;
            received.AddRange(buffer.AsSpan(0, read).ToArray());
        }
        var lines = Encoding.ASCII.GetString([.. received]).Split("\r\n");
        var first = lines[0].Split(' ');
        var headers = lines
            .Skip(1)
            .TakeWhile(line => line.Length > 0)
            .Select(line => line.Split(':', 2))
            .ToDictionary(parts => parts[0].Trim().ToLowerInvariant(), parts => parts[1].Trim(), StringComparer.Ordinal);
        var request = new StubRequest(first[0], first[1], headers);
        lock (_requests)
            _requests.Add(request);
        var reply = _handler(request);
        if (reply.Status == 0)
            return;
        var body = Encoding.UTF8.GetBytes(reply.Body);
        var head = Encoding.ASCII.GetBytes(
            $"HTTP/1.1 {reply.Status} X\r\nContent-Type: application/json\r\nContent-Length: {body.Length}\r\nConnection: close\r\n\r\n"
        );
        await socket.SendAsync(head, _stop.Token);
        await socket.SendAsync(body, _stop.Token);
    }
}
