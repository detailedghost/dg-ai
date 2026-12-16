using System.Security.Cryptography;
using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Paths;
using Dg.Daemon.Credentials;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.DgDb;

public enum AgeIdentitySource
{
    Env,
    Keychain,
    File,
}

public sealed record AgeIdentity(Secret Value, AgeIdentitySource Source);

/// <summary>Reads the age identity: the DG_AGE_IDENTITY file, then the OS keychain, then the state folder file.</summary>
public sealed class AgeIdentityReader
{
    public const string EnvVariable = "DG_AGE_IDENTITY";
    public const string FileName = "identity.agekey";
    public const string DpapiFileName = "identity.dpapi";
    public const string KeychainMarkName = "identity.in-keychain";

    private const string AccountSuffix = ":age-identity";
    private const string PluginPrefix = "AGE-PLUGIN-";
    private const string SecretPrefix = "AGE-SECRET-KEY-";
    private const int ModeMask = 0x1FF;
    private const int OwnerReadWrite = 0x180;
    private const int OctalBase = 8;
    private const string NoIdentity = "no age identity; run the install step first";
    private const string KeychainNotPostQuantum = "the age identity in the OS keychain is not a post-quantum identity";
    private const string KeychainUnreachable =
        "the OS keychain holds the age identity but cannot be reached now; unlock it and retry (dg will not make a new key)";

    private readonly string _stateDir;
    private readonly KeychainSeams _seams;

    public AgeIdentityReader(string stateDir, KeychainSeams seams)
    {
        ArgumentNullException.ThrowIfNull(stateDir);
        ArgumentNullException.ThrowIfNull(seams);
        _stateDir = stateDir;
        _seams = seams;
    }

    public AgeIdentity? Read()
    {
        if (ProcessEnvironment.Get(_seams.Env, EnvVariable) is { Length: > 0 } custom)
        {
            var line = ReadFile(custom) ?? throw new AgeIdentityException($"age identity {custom} was not found");
            return new AgeIdentity(new Secret(line), AgeIdentitySource.Env);
        }
        var found = Keychain()?.Lookup();
        if (found is { Status: KeychainStatus.Found, Key: { } stored })
            return new AgeIdentity(new Secret(DecodeKeychain(stored)), AgeIdentitySource.Keychain);
        if (found is { Status: KeychainStatus.Unreachable } && File.Exists(Path.Combine(_stateDir, KeychainMarkName)))
            throw new AgeIdentityException(KeychainUnreachable);
        return ReadFile(Path.Combine(_stateDir, FileName)) is { } fileLine
            ? new AgeIdentity(new Secret(fileLine), AgeIdentitySource.File)
            : null;
    }

    public AgeIdentity Require() => Read() ?? throw new AgeException(NoIdentity);

    private IKeychainBackend? Keychain()
    {
        var account = KeychainAccounts.For(_stateDir, _seams.HomeDir) + AccountSuffix;
        if (_seams.BackendFor is { } factory)
            return GuardedBackend.Wrap(factory(account));
        return _seams.Platform switch
        {
            DgPlatform.Windows => new DpapiBackend(Path.Join(_stateDir, DpapiFileName), _seams.Env),
            DgPlatform.Linux => GuardedBackend.Wrap(new SecretToolBackend(account, _seams.Env)),
            DgPlatform.MacOs => GuardedBackend.Wrap(new MacKeychainBackend(account, _seams.Env)),
            _ => null,
        };
    }

    private static string DecodeKeychain(Secret stored)
    {
        byte[] bytes;
        try
        {
            bytes = Convert.FromBase64String(stored.Reveal());
        }
        catch (FormatException)
        {
            throw new AgeIdentityException(KeychainNotPostQuantum);
        }
        try
        {
            var identity = Encoding.UTF8.GetString(bytes).Trim();
            return PqIdentity.Is(identity) ? identity : throw new AgeIdentityException(KeychainNotPostQuantum);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
        }
    }

    private static string? ReadFile(string path)
    {
        if (!RegularFile.Is(path))
        {
            return File.Exists(path) || Directory.Exists(path)
                ? throw new AgeIdentityException($"age identity {path} is not a regular file; refusing to read it")
                : null;
        }
        try
        {
            using var stream = new FileStream(
                path,
                FileMode.Open,
                FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete
            );
            if (!OperatingSystem.IsWindows())
            {
                var mode = (int)File.GetUnixFileMode(stream.SafeFileHandle) & ModeMask;
                if (mode != OwnerReadWrite)
                {
                    throw new AgeIdentityException(
                        $"age identity {path} has mode {Convert.ToString(mode, OctalBase)}, expected 600; refusing to read it"
                    );
                }
            }
            using var reader = new StreamReader(stream, Encoding.UTF8);
            return IdentityLine(path, reader.ReadToEnd());
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException)
        {
            return null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new AgeIdentityException($"age identity {path} cannot be read");
        }
    }

    private static string IdentityLine(string path, string text)
    {
        var lines = text.Split('\n');
        foreach (var line in lines)
        {
            if (line.AsSpan().Trim().StartsWith(PluginPrefix, StringComparison.Ordinal))
                throw new AgeIdentityException(
                    $"age identity {path} is a plugin identity; dg supports post-quantum age identities only"
                );
        }
        foreach (var raw in lines)
        {
            var line = raw.Trim();
            if (line.StartsWith(SecretPrefix, StringComparison.Ordinal))
                return PqIdentity.Is(line) ? line : throw NotPostQuantum(path);
        }
        throw NotPostQuantum(path);
    }

    private static AgeIdentityException NotPostQuantum(string path) =>
        new($"age identity {path} is not a post-quantum identity");
}
