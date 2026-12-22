namespace Dg.Phone.Direct.Link;

/// <summary>Counts the accepted sockets that have not finished TLS, over all links.</summary>
internal sealed class HandshakeGate
{
    public const int Limit = 8;

    private int _held;

    public bool TryEnter()
    {
        if (Interlocked.Increment(ref _held) <= Limit)
            return true;
        Interlocked.Decrement(ref _held);
        return false;
    }

    public void Exit() => Interlocked.Decrement(ref _held);
}
