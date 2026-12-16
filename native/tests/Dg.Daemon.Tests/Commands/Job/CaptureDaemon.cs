using System.Net;
using System.Net.Sockets;
using System.Text;

namespace Dg.Daemon.Tests.Commands.Job;

internal sealed record CapturedRequest(string Method, string Path, IReadOnlyDictionary<string, string> Headers, string Body)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Method = ").Append(Method).Append(", Path = ").Append(Path);
        return true;
    }
}

internal sealed class CaptureDaemon : IDisposable
{
    private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
    private readonly Func<CapturedRequest, (int Status, string Body)> _reply;
    private readonly List<CapturedRequest> _requests = [];
    private readonly CancellationTokenSource _stop = new();
    private readonly Task _accepting;

    public CaptureDaemon(Func<CapturedRequest, (int Status, string Body)> reply)
    {
        _reply = reply;
        _listener.Start();
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        _accepting = Task.Run(AcceptAsync);
    }

    public int Port { get; }

    public IReadOnlyList<CapturedRequest> Requests
    {
        get
        {
            lock (_requests)
                return [.. _requests];
        }
    }

    public IReadOnlyList<CapturedRequest> Credentials => [.. Requests.Where(request => request.Path.EndsWith("/credentials", StringComparison.Ordinal))];

    public static (int Status, string Body) Ok(string body = "{}") => (200, body);

    private async Task AcceptAsync()
    {
        try
        {
            while (!_stop.IsCancellationRequested)
            {
                var client = await _listener.AcceptTcpClientAsync(_stop.Token).ConfigureAwait(false);
                _ = Task.Run(() => ServeAsync(client));
            }
        }
        catch (Exception ex) when (ex is OperationCanceledException or ObjectDisposedException or SocketException) { }
    }

    private async Task ServeAsync(TcpClient client)
    {
        using var owned = client;
        var stream = client.GetStream();
        var buffer = new List<byte>();
        var chunk = new byte[4096];
        int head;
        while ((head = IndexOf(buffer, "\r\n\r\n"u8)) < 0)
        {
            var read = await stream.ReadAsync(chunk).ConfigureAwait(false);
            if (read == 0)
                return;
            buffer.AddRange(chunk.AsSpan(0, read).ToArray());
        }
        var lines = Encoding.ASCII.GetString([.. buffer.Take(head)]).Split("\r\n");
        var parts = lines[0].Split(' ');
        var headers = lines.Skip(1).Select(line => line.Split(": ", 2)).ToDictionary(pair => pair[0], pair => pair[1], StringComparer.OrdinalIgnoreCase);
        var length = headers.TryGetValue("Content-Length", out var text) ? int.Parse(text, System.Globalization.CultureInfo.InvariantCulture) : 0;
        while (buffer.Count - (head + 4) < length)
        {
            var read = await stream.ReadAsync(chunk).ConfigureAwait(false);
            if (read == 0)
                break;
            buffer.AddRange(chunk.AsSpan(0, read).ToArray());
        }
        var body = Encoding.UTF8.GetString([.. buffer.Skip(head + 4).Take(length)]);
        var request = new CapturedRequest(parts[0], parts[1], headers, body);
        lock (_requests)
            _requests.Add(request);
        var (status, answer) = _reply(request);
        var payload = Encoding.UTF8.GetBytes(answer);
        var response = Encoding.ASCII.GetBytes($"HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {payload.Length}\r\nConnection: close\r\n\r\n");
        await stream.WriteAsync(response).ConfigureAwait(false);
        await stream.WriteAsync(payload).ConfigureAwait(false);
    }

    private static int IndexOf(List<byte> buffer, ReadOnlySpan<byte> pattern)
    {
        for (var at = 0; at + pattern.Length <= buffer.Count; at++)
        {
            var match = true;
            for (var i = 0; i < pattern.Length && match; i++)
                match = buffer[at + i] == pattern[i];
            if (match)
                return at;
        }
        return -1;
    }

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
}

public sealed class CapturedRequestTests
{
    [Fact]
    public void ToString_RequestWhoseBodyHoldsACredentialValue_PrintsMethodAndPathButNotTheBody()
    {
        var request = new CapturedRequest("POST", "/credentials", new Dictionary<string, string>(), """{"op":"set","value":"tok-plaintext-77"}""");

        var text = request.ToString();

        Assert.Contains("POST", text);
        Assert.Contains("/credentials", text);
        Assert.DoesNotContain("tok-plaintext-77", text);
        Assert.DoesNotContain("\"value\"", text);
        Assert.Contains("tok-plaintext-77", request.Body);
    }
}
