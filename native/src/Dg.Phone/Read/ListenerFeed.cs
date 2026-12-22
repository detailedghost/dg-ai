using System.Threading.Channels;
using Dg.Phone.Local;
using Dg.Phone.Store;

namespace Dg.Phone.Read;

internal sealed class ListenerFeed : IAsyncDisposable
{
    private readonly CancellationTokenSource _stop;
    private readonly Channel<bool> _frames = Channel.CreateBounded<bool>(
        new BoundedChannelOptions(1) { SingleReader = true, FullMode = BoundedChannelFullMode.DropWrite }
    );
    private readonly Task _run;

    private ListenerFeed(string phoneRoot, CancellationToken ct)
    {
        _stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        _run = Task.Run(() => RunAsync(phoneRoot));
    }

    public ChannelReader<bool> Frames => _frames.Reader;

    public static ListenerFeed Start(string phoneRoot, CancellationToken ct) => new(phoneRoot, ct);

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync().ConfigureAwait(false);
        await _run.ConfigureAwait(false);
        _stop.Dispose();
    }

    private async Task RunAsync(string phoneRoot)
    {
        LocalClient? client = null;
        try
        {
            client = await LocalClient.ConnectAsync(phoneRoot, _stop.Token).ConfigureAwait(false);
            if (client is null)
                return;
            var subscribing = client.SubscribeAsync(_stop.Token).AsTask();
            if (await Task.WhenAny(subscribing, Task.Delay(LocalProtocol.ConnectLimit, _stop.Token)).ConfigureAwait(false) != subscribing)
            {
                await _stop.CancelAsync().ConfigureAwait(false);
                await Settle(subscribing).ConfigureAwait(false);
                return;
            }
            if (await subscribing.ConfigureAwait(false) is not { } rows)
                return;
            await foreach (var _ in rows.WithCancellation(_stop.Token).ConfigureAwait(false))
                _frames.Writer.TryWrite(true);
        }
        catch (Exception e) when (e is not OutOfMemoryException) { }
        finally
        {
            _frames.Writer.TryComplete();
            if (client is not null)
                await client.DisposeAsync().ConfigureAwait(false);
        }
    }

    private static async Task Settle(Task<IAsyncEnumerable<MessageInserted>?> task)
    {
        try
        {
            await task.ConfigureAwait(false);
        }
        catch (Exception e) when (e is OperationCanceledException or ObjectDisposedException) { }
    }
}
