using System.Buffers;
using System.Net.WebSockets;
using System.Threading.Channels;
using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

internal sealed partial class RelayConnection
{
    private void StartReconnect()
    {
        lock (_gate)
        {
            if (_reconnecting || _dead)
                return;
            _reconnecting = true;
        }
        Track(Task.Run(ReconnectLoopAsync, CancellationToken.None));
    }

    private async Task ReconnectLoopAsync()
    {
        try
        {
            while (true)
            {
                CancellationTokenSource wake;
                TimeSpan delay;
                lock (_gate)
                {
                    if (_dead || _open)
                    {
                        _reconnecting = false;
                        return;
                    }
                    delay = RelayTimings.BackoffDelay(_attempts, _random());
                    _attempts++;
                    wake = CancellationTokenSource.CreateLinkedTokenSource(_life.Token);
                    _reconnectWake = wake;
                }
                try
                {
                    await Task.Delay(delay, time, wake.Token);
                    await EnsureOpenAsync(RelayTimings.ReconnectDial, _life.Token);
                }
                catch (OperationCanceledException) { }
                finally
                {
                    lock (_gate)
                    {
                        if (ReferenceEquals(_reconnectWake, wake))
                            _reconnectWake = null;
                    }
                    wake.Dispose();
                }
            }
        }
        catch (Exception)
        {
            lock (_gate)
                _reconnecting = false;
        }
    }

    private async Task ReadLoopAsync(ClientWebSocket socket, int generation)
    {
        var buffer = ArrayPool<byte>.Shared.Rent(ReadBufferBytes);
        var message = new ArrayBufferWriter<byte>(ReadBufferBytes);
        try
        {
            while (true)
            {
                message.ResetWrittenCount();
                ValueWebSocketReceiveResult received;
                do
                {
                    received = await socket.ReceiveAsync(buffer.AsMemory(), _life.Token);
                    if (received.MessageType == WebSocketMessageType.Close)
                        return;
                    if (message.WrittenCount + received.Count > MaxMessageBytes)
                        return;
                    message.Write(buffer.AsSpan(0, received.Count));
                } while (!received.EndOfMessage);
                if (received.MessageType == WebSocketMessageType.Text)
                    Dispatch(message.WrittenSpan);
            }
        }
        catch (Exception e)
            when (e
                    is WebSocketException
                        or OperationCanceledException
                        or IOException
                        or ObjectDisposedException
                        or InvalidOperationException
            ) { }
        finally
        {
            ArrayPool<byte>.Shared.Return(buffer);
            OnDropped(generation);
            socket.Dispose();
        }
    }

    private async Task WriteLoopAsync(
        ClientWebSocket socket,
        Channel<OutboundFrame> outbound,
        CancellationToken token
    )
    {
        try
        {
            await foreach (var frame in outbound.Reader.ReadAllAsync(token))
            {
                try
                {
                    if (!frame.Canceled.IsCancellationRequested)
                        await socket.SendAsync(frame.Bytes, WebSocketMessageType.Text, true, token);
                }
                finally
                {
                    frame.Sent?.TrySetResult();
                }
            }
        }
        catch (Exception e)
            when (e
                    is WebSocketException
                        or OperationCanceledException
                        or IOException
                        or ObjectDisposedException
                        or InvalidOperationException
            )
        {
            socket.Abort();
        }
        finally
        {
            outbound.Writer.TryComplete();
            while (outbound.Reader.TryRead(out var unsent))
                unsent.Sent?.TrySetResult();
        }
    }

    private async Task PingLoopAsync(int generation, CancellationToken token)
    {
        try
        {
            while (true)
            {
                await Task.Delay(RelayTimings.PingEvery, time, token);
                if (await PingOnceAsync(generation, token))
                    continue;
                ClientWebSocket? socket;
                lock (_gate)
                    socket = generation == _generation ? _socket : null;
                socket?.Abort();
                return;
            }
        }
        catch (OperationCanceledException) { }
    }

    private async Task<bool> PingOnceAsync(int generation, CancellationToken token)
    {
        var answered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        string id;
        ClientWebSocket? overflowed;
        lock (_gate)
        {
            if (generation != _generation || !_open)
                return true;
            id = $"{PingLabel}:{++_serial}";
            _subs[id] = new RelaySub(
                id,
                RelayFrame.PingFilter,
                null,
                () => answered.TrySetResult(),
                _ => answered.TrySetResult()
            );
            overflowed = Enqueue(RelayFrame.Req(id, RelayFrame.PingFilter));
            if (overflowed is not null)
                _subs.Remove(id);
        }
        if (overflowed is not null)
        {
            overflowed.Abort();
            return false;
        }
        try
        {
            await answered.Task.WaitAsync(RelayTimings.PingWithin, time, token);
            lock (_gate)
            {
                if (_subs.Remove(id) && _open)
                    overflowed = Enqueue(RelayFrame.Close(id));
            }
            overflowed?.Abort();
            return true;
        }
        catch (TimeoutException)
        {
            return false;
        }
        finally
        {
            lock (_gate)
                _subs.Remove(id);
        }
    }

    private void Dispatch(ReadOnlySpan<byte> json)
    {
        if (!RelayFrame.TryParse(json, out var frame))
            return;
        switch (frame.Kind)
        {
            case FrameKind.Event:
                OnEvent(frame);
                break;
            case FrameKind.Eose:
                Find(frame.Id)?.ReceivedEose();
                break;
            case FrameKind.Ok:
                OnOk(frame);
                break;
            case FrameKind.Closed:
                OnClosedFrame(frame);
                break;
        }
    }

    private RelaySub? Find(string id)
    {
        lock (_gate)
            return _subs.GetValueOrDefault(id);
    }

    private void OnEvent(RelayFrame frame)
    {
        if (Find(frame.Id) is not { Sink: { } sink } sub || frame.Event is not { } value)
            return;
        if (value.Id is null || sink.Has(value.Id))
            return;
        if (!sub.Filter.Matches(value) || !EventSignature.IsValid(value))
            return;
        lock (_gate)
        {
            if (sub.LastEmitted is not { } last || last < value.CreatedAt)
                sub.LastEmitted = value.CreatedAt;
        }
        try
        {
            sink.Emit(value);
        }
        catch (Exception) { }
    }

    private void OnOk(RelayFrame frame)
    {
        TaskCompletionSource<PublishAck>? ack;
        lock (_gate)
            _acks.TryGetValue(frame.Id, out ack);
        ack?.TrySetResult(new PublishAck(frame.Accepted, frame.Reason));
    }

    private void OnClosedFrame(RelayFrame frame)
    {
        RelaySub? sub;
        lock (_gate)
        {
            if (!_subs.Remove(frame.Id, out sub))
                return;
            if (!sub.IsPing)
                EndOperation();
        }
        sub.NotifyClosed(frame.Reason);
    }
}
