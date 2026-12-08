namespace Dg.Phone.Receive;

internal sealed class BackgroundWork
{
    private readonly Lock _gate = new();
    private readonly HashSet<Task> _running = [];

    public void Run(Func<ValueTask> work)
    {
        ArgumentNullException.ThrowIfNull(work);
        lock (_gate)
        {
            Task? task = null;
            task = Task.Run(async () =>
            {
                try
                {
                    await work();
                }
                catch (Exception) { }
                finally
                {
                    lock (_gate)
                        _running.Remove(task!);
                }
            });
            _running.Add(task);
        }
    }

    public async ValueTask SettleAsync()
    {
        while (true)
        {
            Task[] snapshot;
            lock (_gate)
                snapshot = [.. _running];
            if (snapshot.Length == 0)
                return;
            await Task.WhenAll(snapshot);
        }
    }
}
