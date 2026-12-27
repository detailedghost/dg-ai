using System.Buffers;
using System.Net.WebSockets;
using System.Threading.Channels;
using Dg.Phone.Nostr;
using Dg.Phone.Store;

namespace Dg.Phone.Relay;

internal sealed partial class RelayConnection(
    string key,
    TimeProvider time,
    Action<RelayConnection> onEnded,
    Func<double>? random = null
)
{
    public const string PingLabel = "<forced-ping>";
    public const string Closed = "relay connection closed";

    internal const int MaxMessageBytes = 1 << 20;
    private const int ReadBufferBytes = 16 * 1024;

    private readonly Lock _gate = new();
    private readonly Uri _uri = new(key);
    private readonly Func<double> _random = random ?? Random.Shared.NextDouble;
    private readonly CancellationTokenSource _life = new();
    private readonly Dictionary<string, RelaySub> _subs = new(StringComparer.Ordinal);
    private readonly Dictionary<string, TaskCompletionSource<PublishAck>> _acks = new(
        StringComparer.Ordinal
    );
    private readonly List<Task> _tasks = [];

    private ClientWebSocket? _socket;
    private Channel<OutboundFrame>? _outbound;
    private CancellationTokenSource? _generationLife;
    private CancellationTokenSource? _reconnectWake;
    private Task<string?>? _dial;
    private ITimer? _idle;
    private int _generation;
    private int _generationSources;
    private int _attempts;
    private int _operations;
    private int _serial;
    private bool _open;
    private bool _dead;
    private bool _reconnecting;

    public string Key { get; } = key;

    internal int LiveGenerationSources => Volatile.Read(ref _generationSources);

    public bool IsDead
    {
        get
        {
            lock (_gate)
                return _dead;
        }
    }

    public async ValueTask<string?> EnsureOpenAsync(
        TimeSpan timeout,
        CancellationToken cancellationToken
    )
    {
        Task<string?> dial;
        lock (_gate)
        {
            if (_dead)
                return Closed;
            if (_open)
                return null;
            if (_dial is null || _dial.IsCompleted)
            {
                _dial = Task.Run(() => DialAsync(timeout), CancellationToken.None);
                Track(_dial);
            }
            dial = _dial;
        }
        return await dial.WaitAsync(cancellationToken);
    }

    public RelaySub? Subscribe(
        RelayFilter filter,
        EventSink sink,
        Action? onEose,
        Action<string>? onClosed,
        bool dialIfClosed
    )
    {
        RelaySub sub;
        var dial = false;
        var refused = false;
        ClientWebSocket? overflowed = null;
        lock (_gate)
        {
            if (_dead)
                return null;
            sub = new RelaySub($"sub:{++_serial}", filter, sink, onEose, onClosed);
            if (!_open && !dialIfClosed)
            {
                refused = true;
            }
            else
            {
                _subs[sub.Id] = sub;
                BeginOperation();
                if (_open)
                    overflowed = Enqueue(RelayFrame.Req(sub.Id, filter));
                else
                    dial = true;
            }
        }
        if (refused)
            sub.NotifyClosed(Closed);
        overflowed?.Abort();
        if (dial)
            Track(Task.Run(DialForSubscriptionAsync, CancellationToken.None));
        return sub;
    }

    public void CloseSub(RelaySub sub)
    {
        ClientWebSocket? overflowed = null;
        lock (_gate)
        {
            if (!_subs.Remove(sub.Id))
                return;
            EndOperation();
            if (_open)
                overflowed = Enqueue(RelayFrame.Close(sub.Id));
        }
        overflowed?.Abort();
        sub.NotifyClosed("closed by caller");
    }

    /// <summary><paramref name="sent"/> ends when the frame has left, or when it can no longer leave. A cancel drops a frame that still waits.</summary>
    public async Task<PublishAck> PublishAsync(
        NostrEvent value,
        TimeSpan confirm,
        TaskCompletionSource sent,
        CancellationToken cancellationToken
    )
    {
        var ack = new TaskCompletionSource<PublishAck>(
            TaskCreationOptions.RunContinuationsAsynchronously
        );
        ClientWebSocket? overflowed = null;
        var queued = false;
        try
        {
            var frame = RelayFrame.Publish(value);
            lock (_gate)
            {
                if (_dead || !_open)
                    return new PublishAck(false, Closed);
                if (!_acks.TryAdd(value.Id!, ack))
                    return new PublishAck(false, "duplicate event");
                overflowed = Enqueue(frame, sent, cancellationToken);
                queued = overflowed is null;
                if (queued)
                    BeginOperation();
                else
                    _acks.Remove(value.Id!);
            }
        }
        finally
        {
            if (!queued)
                sent.TrySetResult();
        }
        if (overflowed is not null)
        {
            overflowed.Abort();
            return new PublishAck(false, Closed);
        }
        try
        {
            return await ack.Task.WaitAsync(
                confirm > TimeSpan.Zero ? confirm : TimeSpan.Zero,
                time,
                cancellationToken
            );
        }
        catch (TimeoutException)
        {
            return new PublishAck(false, "publish timed out");
        }
        finally
        {
            lock (_gate)
            {
                _acks.Remove(value.Id!);
                EndOperation();
            }
        }
    }

    public void Shutdown(string reason)
    {
        List<RelaySub> subs;
        List<TaskCompletionSource<PublishAck>> acks;
        ClientWebSocket? socket;
        CancellationTokenSource? generation;
        CancellationTokenSource? wake;
        lock (_gate)
        {
            if (_dead)
                return;
            _dead = true;
            _open = false;
            subs = [.. _subs.Values];
            _subs.Clear();
            acks = [.. _acks.Values];
            _acks.Clear();
            socket = _socket;
            _socket = null;
            _outbound?.Writer.TryComplete();
            _outbound = null;
            _idle?.Dispose();
            _idle = null;
            generation = _generationLife;
            _generationLife = null;
            wake = _reconnectWake;
        }
        onEnded(this);
        RetireGeneration(generation);
        wake?.Cancel();
        _life.Cancel();
        socket?.Abort();
        foreach (var sub in subs)
            sub.NotifyClosed(reason);
        foreach (var ack in acks)
            ack.TrySetResult(new PublishAck(false, reason));
    }

    public async Task WhenIdleAsync()
    {
        while (true)
        {
            List<Task> pending = [];
            lock (_gate)
            {
                foreach (var task in _tasks)
                {
                    if (!task.IsCompleted)
                        pending.Add(task);
                }
            }
            if (pending.Count == 0)
                return;
            await Task.WhenAll(pending);
        }
    }

    private void Track(Task task)
    {
        lock (_gate)
        {
            _tasks.RemoveAll(static item => item.IsCompleted);
            _tasks.Add(task);
        }
    }

    private void BeginOperation()
    {
        _operations++;
        _idle?.Dispose();
        _idle = null;
    }

    private void EndOperation()
    {
        if (--_operations > 0 || _dead)
            return;
        ArmIdle();
    }

    private void ArmIdle()
    {
        _idle?.Dispose();
        _idle = time.CreateTimer(
            static state => ((RelayConnection)state!).OnIdle(),
            this,
            RelayTimings.Idle,
            Timeout.InfiniteTimeSpan
        );
    }

    private void OnIdle()
    {
        lock (_gate)
        {
            if (_operations > 0 || _dead)
                return;
        }
        Shutdown("relay connection closed by us");
    }

    private async Task DialForSubscriptionAsync()
    {
        try
        {
            await EnsureOpenAsync(RelayTimings.Connect, _life.Token);
        }
        catch (OperationCanceledException) { }
    }

    private async Task<string?> DialAsync(TimeSpan timeout)
    {
        var socket = new ClientWebSocket();
        socket.Options.KeepAliveInterval = RelayTimings.KeepAlive;
        string? failure;
        try
        {
            using var limit = new CancellationTokenSource(timeout, time);
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(
                _life.Token,
                limit.Token
            );
            await socket.ConnectAsync(_uri, linked.Token);
            failure = Install(socket);
        }
        catch (OperationCanceledException)
        {
            failure = _life.IsCancellationRequested ? Closed : "connection timed out";
        }
        catch (Exception)
        {
            failure = "connection failed";
        }
        if (failure is null)
            return null;
        socket.Dispose();
        bool terminate;
        lock (_gate)
            terminate = !_dead && _attempts == 0;
        if (terminate)
            Shutdown("relay connection failed");
        return failure;
    }

    private string? Install(ClientWebSocket socket)
    {
        lock (_gate)
        {
            if (_dead)
                return Closed;
            var generation = ++_generation;
            var reconnection = _attempts > 0;
            _attempts = 0;
            _reconnectWake?.Cancel();
            _socket = socket;
            _open = true;
            var life = CancellationTokenSource.CreateLinkedTokenSource(_life.Token);
            var generationToken = life.Token;
            Interlocked.Increment(ref _generationSources);
            _generationLife = life;
            var outbound = Channel.CreateBounded<OutboundFrame>(
                new BoundedChannelOptions(_subs.Count + RelayTimings.OutboundCapacity)
                {
                    SingleReader = true,
                    FullMode = BoundedChannelFullMode.Wait,
                }
            );
            _outbound = outbound;
            var now = time.GetUtcNow().ToUnixTimeSeconds();
            foreach (var sub in _subs.Values)
            {
                sub.ResetEose();
                var filter =
                    reconnection && sub.LastEmitted is { } last
                        ? sub.Filter with
                        {
                            Since = RelaySince.ForReconnect(
                                last,
                                now,
                                sub.Filter.Since,
                                PhoneDb.LookbackSeconds,
                                PhoneDb.MessageTtlSeconds
                            ),
                        }
                        : sub.Filter;
                outbound.Writer.TryWrite(new OutboundFrame(RelayFrame.Req(sub.Id, filter)));
            }
            Track(Task.Run(() => ReadLoopAsync(socket, generation), CancellationToken.None));
            Track(
                Task.Run(
                    () => WriteLoopAsync(socket, outbound, generationToken),
                    CancellationToken.None
                )
            );
            Track(
                Task.Run(() => PingLoopAsync(generation, generationToken), CancellationToken.None)
            );
            if (_operations == 0)
                ArmIdle();
            return null;
        }
    }

    private void OnDropped(int generation)
    {
        bool reconnect;
        CancellationTokenSource? life;
        lock (_gate)
        {
            if (generation != _generation || !_open)
                return;
            _open = false;
            _socket = null;
            _outbound?.Writer.TryComplete();
            _outbound = null;
            life = _generationLife;
            _generationLife = null;
            reconnect = !_dead && (HasPersistentSubs() || _acks.Count > 0);
        }
        RetireGeneration(life);
        if (reconnect)
            StartReconnect();
        else
            Shutdown(Closed);
    }

    private void RetireGeneration(CancellationTokenSource? life)
    {
        if (life is null)
            return;
        try
        {
            life.Cancel();
        }
        finally
        {
            life.Dispose();
            Interlocked.Decrement(ref _generationSources);
        }
    }

    private bool HasPersistentSubs()
    {
        foreach (var sub in _subs.Values)
        {
            if (!sub.IsPing)
                return true;
        }
        return false;
    }

    /// <summary>Queues a frame under the gate. Returns the socket to abort when its queue is full.</summary>
    private ClientWebSocket? Enqueue(
        byte[] frame,
        TaskCompletionSource? sent = null,
        CancellationToken canceled = default
    ) =>
        _outbound is { } outbound && !outbound.Writer.TryWrite(new OutboundFrame(frame, sent, canceled))
            ? _socket
            : null;

    private readonly record struct OutboundFrame(
        byte[] Bytes,
        TaskCompletionSource? Sent = null,
        CancellationToken Canceled = default
    );
}
