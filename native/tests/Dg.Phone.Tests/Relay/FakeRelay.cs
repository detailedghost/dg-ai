using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Tests.Relay;

internal enum OkMode
{
    Accept,
    Reject,
    Silent,
    Drop,
}

internal sealed record RecordedReq(int Connection, string SubId, RelayFilter Filter);

internal sealed class FakeRelay : IAsyncDisposable
{
    private readonly HttpListener _listener = new();
    private readonly CancellationTokenSource _stop = new();
    private readonly Task _accept;
    private readonly Lock _gate = new();
    private readonly List<Peer> _peers = [];
    private readonly List<NostrEvent> _stored = [];
    private readonly List<RecordedReq> _reqs = [];
    private readonly List<string> _closes = [];
    private readonly List<string> _events = [];
    private int _open;
    private int _accepted;

    public FakeRelay()
    {
        using var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        Port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();
        _listener.Prefixes.Add($"http://127.0.0.1:{Port}/");
        _listener.Start();
        _accept = Task.Run(AcceptAsync);
    }

    public int Port { get; }

    public string Url => $"ws://127.0.0.1:{Port}";

    public bool Refuse { get; set; }

    public bool Mute { get; set; }

    public bool Deaf { get; set; }

    public bool StallEose { get; set; }

    public bool SendUnfiltered { get; set; }

    public TaskCompletionSource? HoldHandshake { get; set; }

    public TaskCompletionSource? HoldReads { get; set; }

    public OkMode Ok { get; set; }

    public string RejectReason { get; set; } = "blocked";

    public int Open => Volatile.Read(ref _open);

    public int Accepted => Volatile.Read(ref _accepted);

    public IReadOnlyList<RecordedReq> Reqs
    {
        get
        {
            lock (_gate)
                return [.. _reqs];
        }
    }

    public IReadOnlyList<string> Closes
    {
        get
        {
            lock (_gate)
                return [.. _closes];
        }
    }

    public IReadOnlyList<string> PublishedIds
    {
        get
        {
            lock (_gate)
                return [.. _events];
        }
    }

    public IReadOnlyList<NostrEvent> Stored
    {
        get
        {
            lock (_gate)
                return [.. _stored];
        }
    }

    public void Store(NostrEvent value)
    {
        lock (_gate)
            _stored.Add(value);
    }

    public void Push(NostrEvent value)
    {
        Store(value);
        Broadcast(value);
    }

    public async Task InjectAsync(string text)
    {
        Peer[] peers;
        lock (_gate)
            peers = [.. _peers];
        foreach (var peer in peers)
            await peer.SendAsync(text);
    }

    public void DropAll()
    {
        Peer[] peers;
        lock (_gate)
            peers = [.. _peers];
        foreach (var peer in peers)
            peer.Abort();
    }

    public async Task WaitUntilAsync(Func<bool> condition, string what)
    {
        for (var attempt = 0; attempt < 2500; attempt++)
        {
            if (condition())
                return;
            await Task.Delay(2, TestContext.Current.CancellationToken);
        }
        throw new TimeoutException($"timed out waiting for {what}");
    }

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        try
        {
            DropAll();
            _listener.Abort();
            await _accept;
        }
        catch (Exception e)
            when (e
                    is HttpListenerException
                        or ObjectDisposedException
                        or IOException
                        or InvalidOperationException
            ) { }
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
            if (Refuse || !context.Request.IsWebSocketRequest)
            {
                context.Response.StatusCode = 503;
                context.Response.Close();
                return;
            }
            if (HoldHandshake is { } hold)
                await hold.Task;
            var accepted = await context.AcceptWebSocketAsync(null);
            var peer = new Peer(accepted.WebSocket, context, Interlocked.Increment(ref _accepted));
            lock (_gate)
                _peers.Add(peer);
            Interlocked.Increment(ref _open);
            try
            {
                await ServeAsync(peer);
            }
            finally
            {
                lock (_gate)
                    _peers.Remove(peer);
                Interlocked.Decrement(ref _open);
                peer.Socket.Dispose();
            }
        }
        catch (Exception e)
            when (e
                    is HttpListenerException
                        or WebSocketException
                        or ObjectDisposedException
                        or OperationCanceledException
                        or InvalidOperationException
            ) { }
    }

    private async Task ServeAsync(Peer peer)
    {
        if (HoldReads is { } hold)
            await hold.Task;
        var buffer = new byte[16 * 1024];
        using var message = new MemoryStream();
        while (peer.Socket.State == WebSocketState.Open)
        {
            message.SetLength(0);
            WebSocketReceiveResult received;
            do
            {
                received = await peer.Socket.ReceiveAsync(buffer, _stop.Token);
                if (received.MessageType == WebSocketMessageType.Close)
                    return;
                message.Write(buffer, 0, received.Count);
            } while (!received.EndOfMessage);
            await HandleFrameAsync(peer, Encoding.UTF8.GetString(message.ToArray()));
        }
    }

    private async Task HandleFrameAsync(Peer peer, string text)
    {
        using var document = JsonDocument.Parse(text);
        var root = document.RootElement;
        switch (root[0].GetString())
        {
            case "REQ":
                await HandleReqAsync(peer, root);
                break;
            case "CLOSE":
                lock (_gate)
                {
                    _closes.Add(root[1].GetString()!);
                    peer.Subs.Remove(root[1].GetString()!);
                }
                break;
            case "EVENT":
                await HandleEventAsync(peer, root[1]);
                break;
        }
    }

    private async Task HandleReqAsync(Peer peer, JsonElement root)
    {
        var subId = root[1].GetString()!;
        var filter = ParseFilter(root[2]);
        List<NostrEvent> matches = [];
        lock (_gate)
        {
            _reqs.Add(new RecordedReq(peer.Index, subId, filter));
            peer.Subs[subId] = filter;
            foreach (var value in _stored)
            {
                if (SendUnfiltered || filter.Matches(value))
                    matches.Add(value);
            }
        }
        if (Mute)
            return;
        matches.Sort((a, b) => b.CreatedAt.CompareTo(a.CreatedAt));
        if (filter.Limit is { } limit && matches.Count > limit)
            matches.RemoveRange(limit, matches.Count - limit);
        foreach (var value in matches)
            await peer.SendAsync(
                $"[\"EVENT\",{SettingsJson.Quote(subId)},{NostrJson.Serialize(value)}]"
            );
        if (!StallEose)
            await peer.SendAsync($"[\"EOSE\",{SettingsJson.Quote(subId)}]");
    }

    private async Task HandleEventAsync(Peer peer, JsonElement element)
    {
        if (!NostrJson.TryParse(element.GetRawText(), out var value))
            return;
        lock (_gate)
            _events.Add(value.Id!);
        if (Mute)
            return;
        switch (Ok)
        {
            case OkMode.Silent:
                return;
            case OkMode.Drop:
                peer.Abort();
                return;
            case OkMode.Reject:
                await peer.SendAsync(
                    $"[\"OK\",\"{value.Id}\",false,{SettingsJson.Quote(RejectReason)}]"
                );
                return;
        }
        lock (_gate)
            _stored.Add(value);
        await peer.SendAsync($"[\"OK\",\"{value.Id}\",true,\"\"]");
        if (!Deaf)
            Broadcast(value);
    }

    private void Broadcast(NostrEvent value)
    {
        List<(Peer Peer, string SubId)> targets = [];
        lock (_gate)
        {
            foreach (var peer in _peers)
            {
                foreach (var (subId, filter) in peer.Subs)
                {
                    if (SendUnfiltered || filter.Matches(value))
                        targets.Add((peer, subId));
                }
            }
        }
        foreach (var (peer, subId) in targets)
        {
            _ = peer.SendAsync(
                $"[\"EVENT\",{SettingsJson.Quote(subId)},{NostrJson.Serialize(value)}]"
            );
        }
    }

    private static RelayFilter ParseFilter(JsonElement element)
    {
        string[]? ids = null;
        int[]? kinds = null;
        string[]? pTags = null;
        long? since = null;
        int? limit = null;
        foreach (var property in element.EnumerateObject())
        {
            switch (property.Name)
            {
                case "ids":
                    ids = [.. property.Value.EnumerateArray().Select(item => item.GetString()!)];
                    break;
                case "kinds":
                    kinds = [.. property.Value.EnumerateArray().Select(item => item.GetInt32())];
                    break;
                case "#p":
                    pTags = [.. property.Value.EnumerateArray().Select(item => item.GetString()!)];
                    break;
                case "since":
                    since = property.Value.GetInt64();
                    break;
                case "limit":
                    limit = property.Value.GetInt32();
                    break;
            }
        }
        return new RelayFilter
        {
            Ids = ids,
            Kinds = kinds,
            PTags = pTags,
            Since = since,
            Limit = limit,
        };
    }

    private sealed class Peer(WebSocket socket, HttpListenerContext context, int index)
    {
        private readonly SemaphoreSlim _send = new(1, 1);

        public WebSocket Socket { get; } = socket;

        public HttpListenerContext Context { get; } = context;

        public int Index { get; } = index;

        public Dictionary<string, RelayFilter> Subs { get; } = [];

        public void Abort()
        {
            Socket.Abort();
            Context.Response.Abort();
        }

        public async Task SendAsync(string text)
        {
            await _send.WaitAsync();
            try
            {
                if (Socket.State == WebSocketState.Open)
                    await Socket.SendAsync(
                        Encoding.UTF8.GetBytes(text),
                        WebSocketMessageType.Text,
                        true,
                        CancellationToken.None
                    );
            }
            catch (Exception e)
                when (e
                        is WebSocketException
                            or ObjectDisposedException
                            or InvalidOperationException
                ) { }
            finally
            {
                _send.Release();
            }
        }
    }
}
