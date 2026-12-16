using System.Text;

namespace Dg.Daemon.Crypto;

public sealed class MacKeychainBackend : IKeychainBackend
{
    private const string Program = "security";
    private const string NotFoundText = "could not be found";
    private readonly string _account;
    private readonly IReadOnlyDictionary<string, string?> _env;

    public MacKeychainBackend(string account, IReadOnlyDictionary<string, string?> env)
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
            var result = KeychainTool.Run(Program, ["find-generic-password", "-a", _account, "-s", KeychainIdentity.Service, "-w"], _env);
            if (!result.Drained)
                return KeychainLookup.Unreachable;
            if (result.Status == 0)
                return KeychainLookup.Found(Encoding.UTF8.GetString(result.Stdout.Span).Trim());
            return Encoding.UTF8.GetString(result.Stderr.Span).Contains(NotFoundText, StringComparison.OrdinalIgnoreCase)
                ? KeychainLookup.Absent
                : KeychainLookup.Unreachable;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return KeychainLookup.Unreachable;
        }
    }

    public StoreOutcome Store(string keyBase64)
    {
        if (!KeychainTool.IsBase64Key(keyBase64) || !KeychainTool.IsSecurityToken(_account))
            return StoreOutcome.Unreachable;
        try
        {
            var script = $"add-generic-password -U -a {_account} -s {KeychainIdentity.Service} -w {keyBase64}\n";
            if (KeychainTool.Run(Program, ["-i"], _env, script).Status != 0)
                return StoreOutcome.Unreachable;
            var stored = Lookup();
            return stored is { Status: KeychainStatus.Found, Key: { } key } && key.Reveal() == keyBase64
                ? StoreOutcome.Stored
                : StoreOutcome.Unreachable;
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
            var result = KeychainTool.Run(Program, ["delete-generic-password", "-a", _account, "-s", KeychainIdentity.Service], _env);
            return result.Status == 0 ? RemoveOutcome.Removed : RemoveOutcome.Unreachable;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return RemoveOutcome.Unreachable;
        }
    }
}
