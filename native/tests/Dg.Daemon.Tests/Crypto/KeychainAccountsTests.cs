using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed class KeychainAccountsTests
{
    private static readonly JsValue Fixture = FixtureJson.Load("crypto", "keychain-accounts.json");

    public static TheoryData<int> AccountRows => new(Enumerable.Range(0, Fixture.List("accounts").Count));

    public static TheoryData<int> PairRows => new(Enumerable.Range(0, Fixture.List("pairs").Count));

    [Theory]
    [MemberData(nameof(AccountRows))]
    public void For_StateDir_GivesTheBunAccountName(int index)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fixture rows are POSIX paths, which Windows resolves against a drive letter");
        var row = Fixture.List("accounts")[index];

        Assert.Equal(row.Text("account"), KeychainAccounts.For(row.Text("stateDir"), row.Text("homeDir")));
    }

    [Theory]
    [MemberData(nameof(PairRows))]
    public void ForPaths_ResolvedPaths_GiveTheBunCurrentAndLegacyAccounts(int index)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fixture rows are POSIX paths, which Windows resolves against a drive letter");
        var row = Fixture.List("pairs")[index];
        var env = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (var (key, value) in row.At("env").Properties)
            env[key] = value.AsString();
        var paths = DgPaths.Resolve(new DgPathSeams(DgPlatform.Linux, row.Text("homeDir"), "/", env)).GetOrThrow();

        var pair = KeychainAccounts.ForPaths(paths, row.Text("homeDir"));

        Assert.Equal(row.Text("current"), pair.Current);
        Assert.Equal(row.Text("legacy"), pair.Legacy);
    }

    [Fact]
    public void For_DefaultHomeStateDir_KeepsTheLegacyAccountName()
    {
        Assert.Equal("chat-store-kek", KeychainAccounts.For("/home/someone/.dg", "/home/someone"));
        Assert.Equal("chat-store-kek", KeychainAccounts.For("/home/someone/.dg/", "/home/someone"));
    }

    [Fact]
    public void For_OtherStateDirs_ScopeEachToItsOwnAccount()
    {
        var first = KeychainAccounts.For("/tmp/dg-a", "/home/someone");
        var second = KeychainAccounts.For("/tmp/dg-b", "/home/someone");

        Assert.Matches("^chat-store-kek:[0-9a-f]{12}$", first);
        Assert.Matches("^chat-store-kek:[0-9a-f]{12}$", second);
        Assert.NotEqual(first, second);
        Assert.Equal(first, KeychainAccounts.For("/tmp/dg-a/", "/home/someone"));
    }
}
