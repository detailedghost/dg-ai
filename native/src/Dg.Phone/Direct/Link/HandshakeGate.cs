namespace Dg.Phone.Direct.Link;

/// <summary>Counts accepted sockets that have not finished TLS: all links together, or one link.</summary>
internal sealed class HandshakeGate(int limit)
{
    public const int Total = 8;
    public const int PerLink = 2;

    private int _held;

    public bool TryEnter()
    {
        if (Interlocked.Increment(ref _held) <= limit)
            return true;
        Interlocked.Decrement(ref _held);
        return false;
    }

    public void Exit() => Interlocked.Decrement(ref _held);
}
