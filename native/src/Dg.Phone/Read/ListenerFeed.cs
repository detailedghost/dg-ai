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
        var rows = await client.SubscribeAsync(stop.Token).ConfigureAwait(false);
        if (rows is null)
        {
            stop.Dispose();
            await client.DisposeAsync().ConfigureAwait(false);
            return null;
        }
        return new ListenerFeed(client, rows, stop);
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
