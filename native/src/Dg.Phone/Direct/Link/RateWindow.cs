using Dg.Phone.Receive;

namespace Dg.Phone.Direct.Link;

internal sealed class RateWindow(int cap, long seconds)
{
    public const int MinuteCap = Presence.PingAnswerCap;
    public const int HourCap = 30;

    private readonly Queue<long> _taken = new(cap);

    public static RateWindow OfOneMinute() => new(MinuteCap, 60);

    public static RateWindow OfOneHour() => new(HourCap, 60 * 60);

    public bool IsIdle(long now)
    {
        while (_taken.TryPeek(out var at) && at <= now - seconds)
            _taken.Dequeue();
        return _taken.Count == 0;
    }

    public bool TryTake(long now)
    {
        if (!IsIdle(now) && _taken.Count >= cap)
            return false;
        _taken.Enqueue(now);
        return true;
    }
}
