using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed class MacKeychainBackendTests
{
    private static readonly IReadOnlyDictionary<string, string?> NoEnv = new Dictionary<string, string?>();

    [Fact]
    public void StoreLookupRemove_OnMacOS_RoundTripsThroughTheRealKeychain()
    {
        Assert.SkipUnless(OperatingSystem.IsMacOS(), "CI-pending: the real keychain needs a macOS runner");
        Assert.SkipUnless(Environment.GetEnvironmentVariable("CI") is { Length: > 0 }, "the real login keychain is touched only on CI");
        var account = $"dg-test-{Guid.NewGuid():N}";
        var backend = new MacKeychainBackend(account, NoEnv);
        const string key = "dGVzdC1rZXktYnl0ZXMtZm9yLXN0b3JlLWNoZWNr";
        try
        {
            Assert.Equal(KeychainStatus.Absent, backend.Lookup().Status);
            Assert.Equal(StoreOutcome.Stored, backend.Store(key));
            Assert.Equal(key, backend.Lookup().Key!.Reveal());
        }
        finally
        {
            backend.Remove();
        }
        Assert.Equal(KeychainStatus.Absent, backend.Lookup().Status);
    }
}
