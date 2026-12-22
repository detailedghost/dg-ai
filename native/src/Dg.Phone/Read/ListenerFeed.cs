using System.Threading.Channels;
using Dg.Phone.Local;

namespace Dg.Phone.Read;

internal sealed class ListenerFeed : IAsyncDisposable
{
    private readonly LocalClient _client;
    private readonly CancellationTokenSource _stop;
    private readonly Channel<bool> _frames = Channel.CreateBounded<bool>(
        new BoundedChannelOptions(1) { SingleReader = true, FullMode = BoundedChannelFullMode.DropWrite }
    );
    private readonly Task _pump;

    private ListenerFeed(LocalClient client, IAsyncEnumerable<Store.MessageInserted> rows, CancellationTokenSource stop)
    {
        _client = client;
        _stop = stop;
        _pump = Task.Run(() => PumpAsync(rows));
    }

    public ChannelReader<bool> Frames => _frames.Reader;

    public static async ValueTask<ListenerFeed?> ConnectAsync(string phoneRoot, CancellationToken ct)
    {
        var client = await LocalClient.ConnectAsync(phoneRoot, ct).ConfigureAwait(false);
        if (client is null)
            return null;
        var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var subscribing = client.SubscribeAsync(stop.Token).AsTask();
        IAsyncEnumerable<Store.MessageInserted>? rows = null;
        try
        {
            if (await Task.WhenAny(subscribing, Task.Delay(LocalProtocol.ConnectLimit, ct)).ConfigureAwait(false) == subscribing)
                rows = await subscribing.ConfigureAwait(false);
        }
        finally
        {
            if (rows is null)
            {
                await stop.CancelAsync().ConfigureAwait(false);
                await Settle(subscribing).ConfigureAwait(false);
                stop.Dispose();
                await client.DisposeAsync().ConfigureAwait(false);
            }
        }
        return rows is null ? null : new ListenerFeed(client, rows, stop);
    }

    private static async Task Settle(Task task)
    {
        try
        {
            await task.ConfigureAwait(false);
        }
        catch (Exception e) when (e is OperationCanceledException or ObjectDisposedException) { }
    }

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync().ConfigureAwait(false);
        await _pump.ConfigureAwait(false);
        await _client.DisposeAsync().ConfigureAwait(false);
        _stop.Dispose();
    }

    private async Task PumpAsync(IAsyncEnumerable<Store.MessageInserted> rows)
    {
        try
        {
            await foreach (var _ in rows.WithCancellation(_stop.Token).ConfigureAwait(false))
                _frames.Writer.TryWrite(true);
        }
        catch (OperationCanceledException) { }
        finally
        {
            _frames.Writer.TryComplete();
        }
    }
}
