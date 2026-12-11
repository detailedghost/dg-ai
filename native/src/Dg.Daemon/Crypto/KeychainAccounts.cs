using System.Security.Cryptography;
using System.Text;
using Dg.Core.Paths;

namespace Dg.Daemon.Crypto;

public sealed record KeychainAccountPair(string Current, string Legacy);

public static class KeychainAccounts
{
    private const int ScopeHashChars = 12;

    public static string For(string stateDir, string homeDir)
    {
        ArgumentNullException.ThrowIfNull(stateDir);
        ArgumentNullException.ThrowIfNull(homeDir);
        var resolved = Resolve(stateDir);
        if (resolved == Resolve(Path.Join(homeDir, ".dg")))
            return KeychainIdentity.Account;
        var scope = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(resolved)));
        return $"{KeychainIdentity.Account}:{scope[..ScopeHashChars]}";
    }

    public static KeychainAccountPair ForPaths(DgPaths paths, string homeDir)
    {
        ArgumentNullException.ThrowIfNull(paths);
        var hasDgHome = paths.StateDir == Path.Join(paths.LegacyHome, "state");
        return new KeychainAccountPair(
            For(paths.StateDir, homeDir),
            hasDgHome ? For(paths.LegacyHome, homeDir) : KeychainIdentity.Account
        );
    }

    private static string Resolve(string path) => Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
}
