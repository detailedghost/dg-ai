using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed class MacKeychainBackendTests
{
    private static readonly IReadOnlyDictionary<string, string?> ToolEnv = new Dictionary<string, string?>
    {
        ["PATH"] = Environment.GetEnvironmentVariable("PATH"),
        ["HOME"] = Environment.GetEnvironmentVariable("HOME"),
    };

    [Fact]
    public void StoreLookupRemove_OnMacOS_RoundTripsThroughTheRealKeychain()
    {
        Assert.SkipUnless(OperatingSystem.IsMacOS(), "CI-pending: the real keychain needs a macOS runner");
        Assert.SkipUnless(Environment.GetEnvironmentVariable("CI") is { Length: > 0 }, "the real login keychain is touched only on CI");
        var account = $"dg-test-{Guid.NewGuid():N}";
        var backend = new MacKeychainBackend(account, ToolEnv);
        const string key = "ERERERERERERERERERERERERERERERERERERERER";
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
