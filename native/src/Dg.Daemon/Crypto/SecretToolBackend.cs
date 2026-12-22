using System.Text;

namespace Dg.Daemon.Crypto;

public sealed class SecretToolBackend : IKeychainBackend
{
    private const string Program = "secret-tool";
    private readonly string _account;
    private readonly IReadOnlyDictionary<string, string?> _env;

    public SecretToolBackend(string account, IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(account);
        ArgumentNullException.ThrowIfNull(env);
        KeychainTool.RefuseUnderTest(env, Program);
        _account = account;
        _env = env;
    }

    public string? SourceLabel => null;

    public KeychainLookup Lookup()
    {
        try
        {
            SecretServiceUnlock.TryUnlock(_env);
            var result = KeychainTool.Run(
                Program,
                ["lookup", "service", KeychainIdentity.Service, "account", _account],
                _env,
                TimeSpan.FromSeconds(8)
            );
            if (!result.Drained)
                return KeychainLookup.Unreachable;
            var key = Encoding.UTF8.GetString(result.Stdout.Span).Trim();
            if (result.Status == 0 && key.Length > 0)
                return KeychainLookup.Found(key);
            return Encoding.UTF8.GetString(result.Stderr.Span).Trim().Length == 0 ? KeychainLookup.Absent : KeychainLookup.Unreachable;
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
            var result = KeychainTool.Run(
                Program,
                ["store", "--label", KeychainIdentity.Label, "service", KeychainIdentity.Service, "account", _account],
                _env,
                keyBase64
            );
            return result.Status == 0 ? StoreOutcome.Stored : StoreOutcome.Unreachable;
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
            var result = KeychainTool.Run(Program, ["clear", "service", KeychainIdentity.Service, "account", _account], _env);
            return result.Status == 0 ? RemoveOutcome.Removed : RemoveOutcome.Unreachable;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return RemoveOutcome.Unreachable;
        }
    }
}
