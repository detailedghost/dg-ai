namespace Dg.Phone.Vault;

public sealed class VaultKeyCache(IVaultKeys keys, TimeProvider time)
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, byte[]> _held = new(StringComparer.Ordinal);
    private Task? _running;

    public PeriodKey? Peek()
    {
        var hit = Cached();
        if (hit is null)
            _ = RefreshAsync();
        return hit;
    }

    public async ValueTask<PeriodKey?> CurrentAsync()
    {
        if (Cached() is { } hit)
            return hit;
        await RefreshAsync();
        return Cached();
    }

    public Task RefreshAsync()
    {
        lock (_gate)
        {
            if (_running is { } running)
                return running;
            var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            _running = done.Task;
            _ = RunAsync(done);
            return done.Task;
        }
    }

    private long Now() => time.GetUtcNow().ToUnixTimeSeconds();

    private PeriodKey? Cached()
    {
        var period = KeyPeriods.Of(Now());
        lock (_gate)
            return _held.TryGetValue(period, out var key) ? new PeriodKey(period, key) : null;
    }

    private async Task RunAsync(TaskCompletionSource done)
    {
        try
        {
            for (var offset = 0; offset <= 1; offset++)
            {
                var period = KeyPeriods.Of(Now(), offset);
                try
                {
                    if (await keys.EnsureAsync(period, CancellationToken.None) is { } key)
                    {
                        lock (_gate)
                            _held[period] = key;
                    }
                }
                catch (Exception e) when (e is not OperationCanceledException) { }
            }
            await keys.DropOldAsync(Now(), CancellationToken.None);
            var current = KeyPeriods.Of(Now());
            lock (_gate)
            {
                foreach (var period in _held.Keys.ToArray())
                {
                    if (string.CompareOrdinal(period, current) < 0)
                        _held.Remove(period);
                }
            }
        }
        finally
        {
            lock (_gate)
                _running = null;
            done.SetResult();
        }
    }
}
