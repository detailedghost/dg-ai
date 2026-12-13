using System.Threading.Channels;
using Dg.Daemon.Host;
using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public sealed class SendFrameInterpreter : IEffectInterpreter
{
    private readonly Lock _gate = new();
    private readonly Dictionary<long, Lane> _lanes = [];

    public bool Handles(IDaemonEffect effect) => effect is SendFrame or CloseSocket;

    public void Add(long socketId, IDaemonSocket socket)
    {
        ArgumentNullException.ThrowIfNull(socket);
        lock (_gate)
            _lanes[socketId] = new Lane(socket);
    }

    public void Remove(long socketId)
    {
        Lane? lane;
        lock (_gate)
            _lanes.Remove(socketId, out lane);
        lane?.Complete();
    }

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        var socketId = effect is SendFrame send ? send.SocketId : ((CloseSocket)effect).SocketId;
        Lane? lane;
        lock (_gate)
            _lanes.TryGetValue(socketId, out lane);
        if (lane is not null)
            lane.Enqueue(effect, poster);
        else if (effect is SendFrame { CompletionKey: { } key })
            poster.Post(new SendCompleted(key));
        return null;
    }

    private sealed class Lane(IDaemonSocket socket)
    {
        private readonly Channel<(IDaemonEffect Effect, IMessagePoster Poster)> _queue = Channel.CreateUnbounded<(
            IDaemonEffect,
            IMessagePoster
        )>(new UnboundedChannelOptions { SingleReader = true });
        private int _started;

        public void Enqueue(IDaemonEffect effect, IMessagePoster poster)
        {
            if (!_queue.Writer.TryWrite((effect, poster)) && effect is SendFrame { CompletionKey: { } key })
                poster.Post(new SendCompleted(key));
            if (Interlocked.Exchange(ref _started, 1) == 0)
                _ = Task.Run(PumpAsync);
        }

        public void Complete() => _queue.Writer.TryComplete();

        private async Task PumpAsync()
        {
            await foreach (var (effect, poster) in _queue.Reader.ReadAllAsync().ConfigureAwait(false))
            {
                try
                {
                    if (effect is SendFrame send)
                        await socket.SendBytesAsync(send.Payload, CancellationToken.None).ConfigureAwait(false);
                    else if (effect is CloseSocket close)
                        await socket.CloseAsync(close.Code, close.Reason, CancellationToken.None).ConfigureAwait(false);
                }
                catch (Exception ex) when (ex is not OutOfMemoryException)
                {
                    poster.Post(new EffectFailed(effect, ex.Message));
                }
                finally
                {
                    if (effect is SendFrame { CompletionKey: { } key })
                        poster.Post(new SendCompleted(key));
                }
            }
        }
    }
}
