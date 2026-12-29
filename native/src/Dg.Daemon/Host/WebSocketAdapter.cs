using System.Buffers;
using System.Net.WebSockets;
using System.Text;
using System.Text.Unicode;
using Dg.Daemon.Sockets;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Host;

internal sealed class WebSocketAdapter(WebSocket socket) : IDaemonSocket
{
    private const int ChunkSize = 4096;
    private const int MaxMessageBytes = ChatFormat.MaxPayloadBytes + SocketLimits.PayloadHeadroomBytes;
    private const int RetainedBytes = 64 * 1024;

    private readonly SemaphoreSlim _sendGate = new(1, 1);
    private ArrayBufferWriter<byte> _message = new(ChunkSize);

    public int LastMessageBytes { get; private set; } = -1;

    internal int ReceiveCapacity => _message.Capacity;

    public async ValueTask SendTextAsync(string text, CancellationToken ct) =>
        await SendBytesAsync(Encoding.UTF8.GetBytes(text), ct).ConfigureAwait(false);

    public async ValueTask SendBytesAsync(ReadOnlyMemory<byte> utf8, CancellationToken ct)
    {
        await _sendGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
                await socket.SendAsync(utf8, WebSocketMessageType.Text, true, ct).ConfigureAwait(false);
        }
        finally
        {
            _sendGate.Release();
        }
    }

    public async ValueTask CloseAsync(int code, string reason, CancellationToken ct)
    {
        await _sendGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
                await socket.CloseOutputAsync((WebSocketCloseStatus)code, reason, ct).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is WebSocketException or ObjectDisposedException) { }
        finally
        {
            _sendGate.Release();
        }
    }

    public async ValueTask<byte[]?> ReceiveAsync(CancellationToken ct)
    {
        _message.ResetWrittenCount();
        try
        {
            while (socket.State == WebSocketState.Open)
            {
                var result = await socket.ReceiveAsync(_message.GetMemory(ChunkSize), ct).ConfigureAwait(false);
                if (result.MessageType == WebSocketMessageType.Close)
                {
                    await CloseAsync((int)(socket.CloseStatus ?? WebSocketCloseStatus.NormalClosure), "", ct)
                        .ConfigureAwait(false);
                    return null;
                }
                _message.Advance(result.Count);
                if (_message.WrittenCount > MaxMessageBytes)
                {
                    Release();
                    socket.Abort();
                    return null;
                }
                if (!result.EndOfMessage)
                    continue;
                LastMessageBytes = _message.WrittenCount;
                var bytes = Utf8.IsValid(_message.WrittenSpan)
                    ? _message.WrittenSpan.ToArray()
                    : Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(_message.WrittenSpan));
                Release();
                return bytes;
            }
        }
        catch (WebSocketException)
        {
            return null;
        }
        return null;
    }

    private void Release()
    {
        if (_message.Capacity > RetainedBytes)
            _message = new ArrayBufferWriter<byte>(ChunkSize);
        else
            _message.ResetWrittenCount();
    }
}
