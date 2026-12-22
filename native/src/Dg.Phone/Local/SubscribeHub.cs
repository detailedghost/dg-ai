using System.Threading.Channels;
using Dg.Phone.Store;

namespace Dg.Phone.Local;

internal sealed class SubscribeHub
{
    private readonly Lock _gate = new();
    private readonly List<Subscriber> _subscribers = [];

    public Subscriber Add(Action onOverflow)
    {
        var subscriber = new Subscriber(onOverflow);
        lock (_gate)
            _subscribers.Add(subscriber);
        return subscriber;
    }

    public void Remove(Subscriber subscriber)
    {
        lock (_gate)
            _subscribers.Remove(subscriber);
        subscriber.Complete();
    }

    public void Publish(MessageInserted row)
    {
        Subscriber[] snapshot;
        lock (_gate)
            snapshot = [.. _subscribers];
        foreach (var subscriber in snapshot)
        {
            try
            {
                subscriber.Offer(row);
            }
            catch (Exception e) when (e is not OutOfMemoryException) { }
        }
    }

    public sealed class Subscriber(Action onOverflow)
    {
        private readonly Channel<MessageInserted> _queue = Channel.CreateBounded<MessageInserted>(
            new BoundedChannelOptions(LocalProtocol.SubscriberQueue)
            {
                SingleReader = true,
                FullMode = BoundedChannelFullMode.Wait,
            }
        );

        public ChannelReader<MessageInserted> Rows => _queue.Reader;

        public void Offer(MessageInserted row)
        {
            if (_queue.Writer.TryWrite(row))
                return;
            try
            {
                onOverflow();
            }
            catch (ObjectDisposedException) { }
        }

        public void Complete() => _queue.Writer.TryComplete();
    }
}
