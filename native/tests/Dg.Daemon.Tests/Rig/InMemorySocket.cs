using System.Text;
using System.Threading.Channels;

namespace Dg.Daemon.Tests.Rig;

public sealed class InMemorySocket : IDaemonSocket
{
    private readonly Channel<string> _incoming = Channel.CreateUnbounded<string>();
    private readonly Channel<string> _outgoing = Channel.CreateUnbounded<string>();
    private readonly List<string> _sent = [];
    private readonly Lock _gate = new();
    private TaskCompletionSource? _drain;
    private (int Code, string Reason)? _closed;

    public (int Code, string Reason)? Closed
    {
        get
        {
            lock (_gate)
                return _closed;
        }
    }

    public IReadOnlyList<string> Sent
    {
        get
        {
            lock (_gate)
                return [.. _sent];
        }
    }

    public int SendAttempts { get; private set; }

    public bool FailSends { get; set; }

    public void Withhold() => _drain = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

    public void Release() => _drain?.TrySetResult();

    public void Receive(string text) => _incoming.Writer.TryWrite(text);

    public void Disconnect() => _incoming.Writer.TryComplete();

    public async ValueTask SendTextAsync(string text, CancellationToken ct) => await Record(text, ct).ConfigureAwait(false);

    public async ValueTask SendBytesAsync(ReadOnlyMemory<byte> utf8, CancellationToken ct) =>
        await Record(Encoding.UTF8.GetString(utf8.Span), ct).ConfigureAwait(false);

    public ValueTask CloseAsync(int code, string reason, CancellationToken ct)
    {
        lock (_gate)
            _closed = (code, reason);
        _incoming.Writer.TryComplete();
        return ValueTask.CompletedTask;
    }

    public async ValueTask<byte[]?> ReceiveAsync(CancellationToken ct)
    {
        try
        {
            return Encoding.UTF8.GetBytes(await _incoming.Reader.ReadAsync(ct).ConfigureAwait(false));
        }
        catch (ChannelClosedException)
        {
            return null;
        }
    }

    public async Task<string?> NextAsync(TimeSpan wait)
    {
        using var cts = new CancellationTokenSource(wait);
        try
        {
            return await _outgoing.Reader.ReadAsync(cts.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            return null;
        }
    }

    public bool HasQueued => _outgoing.Reader.TryPeek(out _);

    private async ValueTask Record(string text, CancellationToken ct)
    {
        lock (_gate)
            SendAttempts++;
        if (FailSends)
            throw new IOException("the socket is gone");
        if (_drain is { } gate)
            await gate.Task.WaitAsync(ct).ConfigureAwait(false);
        lock (_gate)
            _sent.Add(text);
        _outgoing.Writer.TryWrite(text);
    }
}
