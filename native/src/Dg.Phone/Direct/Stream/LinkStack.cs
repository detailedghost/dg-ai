using System.Buffers;
using System.Net.Security;
using System.Net.WebSockets;
using System.Threading.Channels;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Direct;

/// <summary>Mutual pinned TLS, WebSocket and NIP-01 EVENT and OK over one byte stream.</summary>
internal sealed class LinkStack : IAsyncDisposable
{
    public const string Closed = "direct link closed";
    public const int MaxMessageBytes = RelayConnection.MaxMessageBytes;

    public static readonly TimeSpan OpenLimit = TimeSpan.FromSeconds(5);

    private const int ReadBufferBytes = 16 * 1024;
    private const int FingerprintBytes = 32;

    private readonly Lock _gate = new();
    private readonly WebSocket _socket;
    private readonly LinkOptions _options;
    private readonly CancellationTokenSource _life = new();
    private readonly Dictionary<string, TaskCompletionSource<PublishAck>> _acks = new(
        StringComparer.Ordinal
    );
    private readonly Channel<Outbound> _outbound = Channel.CreateBounded<Outbound>(
        new BoundedChannelOptions(RelayTimings.OutboundCapacity) { SingleReader = true }
    );
    private bool _closed;

    private LinkStack(WebSocket socket, LinkOptions options)
    {
        _socket = socket;
        _options = options;
        Completion = Task.Run(RunAsync, CancellationToken.None);
    }

    /// <summary>Ends when the link is closed by either side. It never faults.</summary>
    public Task Completion { get; }

    /// <summary>Takes the stream and disposes it on failure and at the end of the link.</summary>
    public static async Task<LinkStack> OpenAsync(
        Stream stream,
        LinkRole role,
        string peerFp,
        LinkOptions options,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(stream);
        ArgumentNullException.ThrowIfNull(peerFp);
        ArgumentNullException.ThrowIfNull(options);
        var tls = new SslStream(stream, leaveInnerStreamOpen: false);
        try
        {
            var pin = new byte[FingerprintBytes];
            if (!Hex.TryDecode(peerFp, pin))
                throw new ArgumentException("not a SHA-256 fingerprint", nameof(peerFp));
            using var limit = new CancellationTokenSource(OpenLimit, options.Time);
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(
                cancellationToken,
                limit.Token
            );
            try
            {
                await LinkTls
                    .AuthenticateAsync(
                        tls,
                        role,
                        pin,
                        options.Certificate.Certificate,
                        linked.Token
                    )
                    .ConfigureAwait(false);
                var socket =
                    role == LinkRole.Client
                        ? await LinkUpgrade.ConnectAsync(tls, linked.Token).ConfigureAwait(false)
                        : await LinkUpgrade.AcceptAsync(tls, linked.Token).ConfigureAwait(false);
                return new LinkStack(socket, options);
            }
            catch (OperationCanceledException e)
                when (limit.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
            {
                throw new TimeoutException("direct link handshake timed out", e);
            }
        }
        catch
        {
            await tls.DisposeAsync().ConfigureAwait(false);
            throw;
        }
    }

    public async Task<PublishAck> SendAsync(
        NostrEvent value,
        TimeSpan confirm,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(value);
        ArgumentException.ThrowIfNullOrEmpty(value.Id);
        cancellationToken.ThrowIfCancellationRequested();
        var frame = RelayFrame.Publish(value);
        if (frame.Length > MaxMessageBytes)
            return new PublishAck(false, "event too large");
        var ack = new TaskCompletionSource<PublishAck>(
            TaskCreationOptions.RunContinuationsAsynchronously
        );
        lock (_gate)
        {
            if (_closed)
                return new PublishAck(false, Closed);
            if (!_acks.TryAdd(value.Id, ack))
                return new PublishAck(false, "duplicate event");
        }
        try
        {
            if (!_outbound.Writer.TryWrite(new Outbound(frame, ack.Task)))
                return new PublishAck(false, "direct link busy");
            return await ack
                .Task.WaitAsync(confirm, _options.Time, cancellationToken)
                .ConfigureAwait(false);
        }
        catch (TimeoutException)
        {
            return new PublishAck(false, "publish timed out");
        }
        finally
        {
            ack.TrySetCanceled(CancellationToken.None);
            lock (_gate)
                _acks.Remove(value.Id);
        }
    }

    public async ValueTask DisposeAsync()
    {
        Close();
        await Completion.ConfigureAwait(false);
    }

    private async Task RunAsync()
    {
        var read = ReadLoopAsync();
        var write = WriteLoopAsync();
        await Task.WhenAny(read, write).ConfigureAwait(false);
        Close();
        try
        {
            await Task.WhenAll(read, write).ConfigureAwait(false);
        }
        catch (Exception) { }
        _socket.Dispose();
    }

    private void Close()
    {
        List<TaskCompletionSource<PublishAck>> acks;
        lock (_gate)
        {
            if (_closed)
                return;
            _closed = true;
            acks = [.. _acks.Values];
        }
        _outbound.Writer.TryComplete();
        _life.Cancel();
        _socket.Abort();
        foreach (var ack in acks)
            ack.TrySetResult(new PublishAck(false, Closed));
    }

    private async Task ReadLoopAsync()
    {
        var buffer = new byte[ReadBufferBytes];
        var message = new ArrayBufferWriter<byte>(ReadBufferBytes);
        while (true)
        {
            message.ResetWrittenCount();
            ValueWebSocketReceiveResult received;
            do
            {
                received = await _socket
                    .ReceiveAsync(buffer.AsMemory(), _life.Token)
                    .ConfigureAwait(false);
                if (received.MessageType != WebSocketMessageType.Text)
                    return;
                if (message.WrittenCount + received.Count > MaxMessageBytes)
                    return;
                message.Write(buffer.AsSpan(0, received.Count));
            } while (!received.EndOfMessage);
            if (!Handle(message.WrittenSpan))
                return;
        }
    }

    private async Task WriteLoopAsync()
    {
        await foreach (
            var item in _outbound.Reader.ReadAllAsync(_life.Token).ConfigureAwait(false)
        )
        {
            if (item.Waiter is { IsCompleted: true })
                continue;
            await _socket
                .SendAsync(item.Frame, WebSocketMessageType.Text, true, _life.Token)
                .ConfigureAwait(false);
        }
    }

    private bool Handle(ReadOnlySpan<byte> json)
    {
        if (!LinkFrame.TryParse(json, out var frame))
            return false;
        if (frame.Event is { } value)
            return _outbound.Writer.TryWrite(
                new Outbound(LinkFrame.Ok(frame.Id, Admit(value)), Waiter: null)
            );
        TaskCompletionSource<PublishAck>? ack;
        lock (_gate)
            _acks.TryGetValue(frame.Id, out ack);
        ack?.TrySetResult(new PublishAck(frame.Accepted, frame.Reason));
        return true;
    }

    private PublishAck Admit(NostrEvent value)
    {
        if (value.Kind != NostrKinds.GiftWrap)
            return new PublishAck(false, "blocked: kind not allowed");
        if (!EventSignature.IsValid(value))
            return new PublishAck(false, "invalid: bad signature");
        try
        {
            var now = _options.Time.GetUtcNow().ToUnixTimeSeconds();
            return _options.Pipeline.AdmitLive(value, _options.Keys(), now)
                is LiveVerdict.Stranger
                    or LiveVerdict.Rejected
                ? new PublishAck(false, "blocked: not admitted")
                : new PublishAck(true);
        }
        catch (Exception)
        {
            return new PublishAck(false, "error: not stored");
        }
    }

    private readonly record struct Outbound(byte[] Frame, Task? Waiter);
}
