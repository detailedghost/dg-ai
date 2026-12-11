using System.Text.RegularExpressions;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed partial class KeychainIdentityTests
{
    private static readonly string Backends = File.ReadAllText(
        RepoPaths.Combine("pkg", "dg-daemon", "src", "crypto", "keychain-backends.ts")
    );

    private static string Literal(Regex pattern) =>
        pattern.Match(Backends) is { Success: true } match
            ? match.Groups[1].Value
            : throw new InvalidOperationException($"keychain-backends.ts has no {pattern}");

    [Fact]
    public void Identity_ServiceAndAccount_MatchTheLiteralsBunStoredTheKekUnder()
    {
        Assert.Equal(KeychainIdentity.Service, Literal(ServicePattern()));
        Assert.Equal(KeychainIdentity.Account, Literal(AccountPattern()));
        Assert.Equal("dg-server", KeychainIdentity.Service);
        Assert.Equal("chat-store-kek", KeychainIdentity.Account);
    }

    [Fact]
    public void Identity_StoreLabel_MatchesTheBunLabel()
    {
        Assert.Equal(KeychainIdentity.Label, Literal(LabelPattern()));
    }

    [GeneratedRegex("const SERVICE = \"([^\"]+)\"")]
    private static partial Regex ServicePattern();

    [GeneratedRegex("const ACCOUNT = \"([^\"]+)\"")]
    private static partial Regex AccountPattern();

    [GeneratedRegex("\"--label\",\\s*\"([^\"]+)\"")]
    private static partial Regex LabelPattern();
}
