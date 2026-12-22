using Dg.Phone.Receive;

namespace Dg.Phone.Direct.Link;

internal sealed class RateWindow
{
    public const int Cap = Presence.PingAnswerCap;
    public const long Seconds = 60;

    private readonly Queue<long> _taken = new(Cap);

    public bool TryTake(long now)
    {
        while (_taken.TryPeek(out var at) && at <= now - Seconds)
            _taken.Dequeue();
        if (_taken.Count >= Cap)
            return false;
        _taken.Enqueue(now);
        return true;
    }
}
