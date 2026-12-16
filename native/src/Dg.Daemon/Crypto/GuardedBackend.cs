namespace Dg.Daemon.Crypto;

public static class GuardedBackend
{
    public static IKeychainBackend Wrap(IKeychainBackend backend)
    {
        ArgumentNullException.ThrowIfNull(backend);
        return new Guarded(backend);
    }

    private sealed class Guarded(IKeychainBackend inner) : IKeychainBackend
    {
        public string? SourceLabel => inner.SourceLabel;

        public KeychainLookup Lookup()
        {
            try
            {
                return inner.Lookup();
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                return KeychainLookup.Unreachable;
            }
        }

        public StoreOutcome Store(string keyBase64)
        {
            try
            {
                return inner.Store(keyBase64);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                return StoreOutcome.Unreachable;
            }
        }

        public RemoveOutcome Remove()
        {
            try
            {
                return inner.Remove();
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                return RemoveOutcome.Unreachable;
            }
        }
    }
}
