using Dg.Core.Credentials;

namespace Dg.Daemon.Crypto;

public enum KeychainStatus
{
    Found,
    Absent,
    Unreachable,
}

public enum StoreOutcome
{
    Stored,
    Unreachable,
}

public enum RemoveOutcome
{
    Removed,
    Unreachable,
}

public sealed record KeychainLookup(KeychainStatus Status, Secret? Key)
{
    public static KeychainLookup Absent { get; } = new(KeychainStatus.Absent, null);

    public static KeychainLookup Unreachable { get; } = new(KeychainStatus.Unreachable, null);

    public static KeychainLookup Found(string keyBase64) => new(KeychainStatus.Found, new Secret(keyBase64));
}

public interface IKeychainBackend
{
    string? SourceLabel { get; }

    KeychainLookup Lookup();

    StoreOutcome Store(string keyBase64);

    RemoveOutcome Remove();
}

public sealed class RealKeychainInTestException(string backend)
    : Exception($"refusing to use the real {backend} keychain backend under test; inject a fake backend or set DG_KEY_SOURCE=file");
