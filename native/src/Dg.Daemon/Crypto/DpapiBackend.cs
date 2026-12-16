using System.Security.Cryptography;
using Dg.Core.Files;

namespace Dg.Daemon.Crypto;

public sealed class DpapiBackend : IKeychainBackend
{
    public DpapiBackend(string path, IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(path);
        ArgumentNullException.ThrowIfNull(env);
        KeychainTool.RefuseUnderTest(env, "powershell");
        Path = path;
    }

    public string Path { get; }

    public string? SourceLabel => "dpapi-protected-file";

    public KeychainLookup Lookup()
    {
        if (!File.Exists(Path))
            return KeychainLookup.Absent;
        if (!OperatingSystem.IsWindows())
            return KeychainLookup.Unreachable;
        try
        {
            var plain = Dpapi.Unprotect(PrivateFile.ReadAllBytes(Path));
            try
            {
                return plain.Length > 0 ? KeychainLookup.Found(Convert.ToBase64String(plain)) : KeychainLookup.Unreachable;
            }
            finally
            {
                CryptographicOperations.ZeroMemory(plain);
            }
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return KeychainLookup.Unreachable;
        }
    }

    public StoreOutcome Store(string keyBase64)
    {
        if (!OperatingSystem.IsWindows())
            return StoreOutcome.Unreachable;
        try
        {
            if (!KeychainTool.IsBase64Key(keyBase64))
                return StoreOutcome.Unreachable;
            var plain = Convert.FromBase64String(keyBase64);
            try
            {
                PrivateFile.WriteAtomic(Path, Dpapi.Protect(plain));
            }
            finally
            {
                CryptographicOperations.ZeroMemory(plain);
            }
            return StoreOutcome.Stored;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return StoreOutcome.Unreachable;
        }
    }

    public RemoveOutcome Remove() => RemoveOutcome.Unreachable;
}
