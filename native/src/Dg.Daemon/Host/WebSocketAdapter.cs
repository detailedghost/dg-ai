using System.Buffers;
using System.Net.WebSockets;
using System.Text;

namespace Dg.Daemon.Host;

internal sealed class WebSocketAdapter(WebSocket socket) : IDaemonSocket
{
    private const int ChunkSize = 4096;
    private const int MaxMessageBytes = 1024 * 1024;
    private const int MessageTooBig = 1009;

    private readonly SemaphoreSlim _sendGate = new(1, 1);
    private readonly ArrayBufferWriter<byte> _message = new(ChunkSize);

    public async ValueTask SendTextAsync(string text, CancellationToken ct)
    {
        await _sendGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            await socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, ct).ConfigureAwait(false);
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

    public async ValueTask<string?> ReceiveTextAsync(CancellationToken ct)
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
                    await CloseAsync(MessageTooBig, "message too big", ct).ConfigureAwait(false);
                    return null;
                }
                if (!result.EndOfMessage)
                    continue;
                if (result.MessageType == WebSocketMessageType.Text)
                    return Encoding.UTF8.GetString(_message.WrittenSpan);
                _message.ResetWrittenCount();
            }
        }
        catch (WebSocketException)
        {
            return null;
        }
        return null;
    }
}
