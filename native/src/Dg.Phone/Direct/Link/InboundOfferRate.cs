namespace Dg.Phone.Direct.Link;

internal sealed class InboundOfferRate
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, (RateWindow Minute, RateWindow Hour)> _windows = new(
        StringComparer.Ordinal
    );

    internal int Count
    {
        get
        {
            lock (_gate)
                return _windows.Count;
        }
    }

    public bool TryTake(string npub, long now)
    {
        lock (_gate)
        {
            if (!_windows.TryGetValue(npub, out var windows))
            {
                ForgetIdle(now);
                windows = (RateWindow.OfOneMinute(), RateWindow.OfOneHour());
                _windows.Add(npub, windows);
            }
            return windows.Minute.TryTake(now) && windows.Hour.TryTake(now);
        }
    }

    private void ForgetIdle(long now)
    {
        foreach (var (npub, windows) in _windows)
        {
            if (windows.Minute.IsIdle(now) && windows.Hour.IsIdle(now))
                _windows.Remove(npub);
        }
    }
}
