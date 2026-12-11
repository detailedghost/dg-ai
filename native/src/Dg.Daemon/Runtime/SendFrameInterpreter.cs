using System.Threading.Channels;
using Dg.Daemon.Host;
using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public sealed class SendFrameInterpreter : IEffectInterpreter
{
    private readonly Lock _gate = new();
    private readonly Dictionary<long, Lane> _lanes = [];

    public bool Handles(IDaemonEffect effect) => effect is SendFrame;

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
        var send = (SendFrame)effect;
        Lane? lane;
        lock (_gate)
            _lanes.TryGetValue(send.SocketId, out lane);
        lane?.Enqueue(send, poster);
        return null;
    }

    private sealed class Lane(IDaemonSocket socket)
    {
        private readonly Channel<(SendFrame Send, IMessagePoster Poster)> _queue = Channel.CreateUnbounded<(
            SendFrame,
            IMessagePoster
        )>(new UnboundedChannelOptions { SingleReader = true });
        private int _started;

        public void Enqueue(SendFrame send, IMessagePoster poster)
        {
            _queue.Writer.TryWrite((send, poster));
            if (Interlocked.Exchange(ref _started, 1) == 0)
                _ = Task.Run(PumpAsync);
        }

        public void Complete() => _queue.Writer.TryComplete();

        private async Task PumpAsync()
        {
            await foreach (var (send, poster) in _queue.Reader.ReadAllAsync().ConfigureAwait(false))
            {
                try
                {
                    await socket.SendTextAsync(send.Text, CancellationToken.None).ConfigureAwait(false);
                }
                catch (Exception ex) when (ex is not OutOfMemoryException)
                {
                    poster.Post(new EffectFailed(send, ex.Message));
                }
            }
        }
    }
}
