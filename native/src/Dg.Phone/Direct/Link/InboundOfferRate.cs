namespace Dg.Phone.Direct.Link;

internal sealed class InboundOfferRate
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, (RateWindow Minute, RateWindow Hour)> _windows = new(
        StringComparer.Ordinal
    );

    public bool TryTake(string npub, long now)
    {
        lock (_gate)
        {
            if (!_windows.TryGetValue(npub, out var windows))
            {
                windows = (RateWindow.OfOneMinute(), RateWindow.OfOneHour());
                _windows.Add(npub, windows);
            }
            return windows.Minute.TryTake(now) && windows.Hour.TryTake(now);
        }
    }
}
