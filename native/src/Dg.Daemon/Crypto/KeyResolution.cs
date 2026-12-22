using System.Security.Cryptography;
using Dg.Core.Credentials;

namespace Dg.Daemon.Crypto;

public sealed record ResolveDataKeyInput(CryptoMeta? Existing, string KeyPath, KeyMode Mode, IKeychainBackend? Keychain);

public sealed record KeyCandidate(string Source, KeychainStatus Status, string? KeyId = null);

public sealed class ResolvedKey(bool minted, CryptoMeta meta, IReadOnlyList<string> warnings, byte[] dataKey) : IDisposable
{
    public bool Minted { get; } = minted;

    public CryptoMeta Meta { get; } = meta;

    public IReadOnlyList<string> Warnings { get; } = warnings;

    public ReadOnlySpan<byte> DataKey => dataKey;

    public void Dispose() => CryptographicOperations.ZeroMemory(dataKey);
}

public sealed class KeyResolutionRefusedException(string recordedSource, string recordedKeyId, IReadOnlyList<KeyCandidate> candidates)
    : Exception(
        $"key resolution refused: no resolvable candidate matches recorded key_id {recordedKeyId} (recorded source: {recordedSource})"
    )
{
    public string RecordedSource { get; } = recordedSource;

    public string RecordedKeyId { get; } = recordedKeyId;

    public IReadOnlyList<KeyCandidate> Candidates { get; } = candidates;
}

/// <summary>
/// The recorded key lives in the keychain and the keychain service cannot be read.
/// The store keeps that recorded key.
/// </summary>
public sealed class KeychainUnreachableException : Exception
{
    public const string Lead = "the keychain is locked or not running";

    public KeychainUnreachableException(string recordedSource, string recordedKeyId, IReadOnlyList<KeyCandidate> candidates)
        : base(Text(recordedSource, recordedKeyId))
    {
        RecordedSource = recordedSource;
        RecordedKeyId = recordedKeyId;
        Candidates = candidates;
    }

    public string RecordedSource { get; }

    public string RecordedKeyId { get; }

    public IReadOnlyList<KeyCandidate> Candidates { get; }

    public static string Text(string recordedSource, string recordedKeyId) =>
        $"key resolution refused: {Lead}, so recorded key_id {recordedKeyId} cannot be read (recorded source: {recordedSource}); dg will not mint a replacement key";
}

public sealed class KeychainEntryExistsException(string backend)
    : Exception(
        $"keychain mint refused: a {backend} key-encryption key already exists and this store has no record of it; remove it by hand only if it protects no data"
    )
{
    public string Backend { get; } = backend;
}

public static class KeyResolution
{
    private const int FormatVersion = 1;
    private const int KeyBytes = 32;
    private const string KeychainLabel = "keychain";
    private const string KeychainModeWithoutBackend = "DG_KEY_SOURCE=keychain requires a keychain backend";
    private const string KeychainMintUnreachable =
        "keychain mint refused: backend reported unreachable while writing the key-encryption key";

    public static ResolvedKey Resolve(ResolveDataKeyInput input, IRandomSource random)
    {
        ArgumentNullException.ThrowIfNull(input);
        ArgumentNullException.ThrowIfNull(random);
        return input.Existing is { } existing ? ResolveExisting(existing, input) : MintFresh(input, random);
    }

    /// <summary>Resolves the data key of a sibling database, minting one wrapped by the KEK that daemon.db recorded.</summary>
    public static ResolvedKey ResolveSibling(ResolveDataKeyInput input, CryptoMeta kek, IRandomSource random)
    {
        ArgumentNullException.ThrowIfNull(input);
        ArgumentNullException.ThrowIfNull(kek);
        ArgumentNullException.ThrowIfNull(random);
        if (input.Existing is { } existing)
            return ResolveExisting(existing, input);
        var dataKey = Draw(random, KeyBytes);
        byte[]? found = null;
        try
        {
            found = FindKek(kek, input);
            return Minted(kek.KeyId, kek.KeySource, found, dataKey, [], random);
        }
        catch
        {
            CryptographicOperations.ZeroMemory(dataKey);
            throw;
        }
        finally
        {
            if (found is not null)
                CryptographicOperations.ZeroMemory(found);
        }
    }

    private static ResolvedKey ResolveExisting(CryptoMeta existing, ResolveDataKeyInput input)
    {
        var kek = FindKek(existing, input);
        try
        {
            return new ResolvedKey(false, existing, [], DataKeyWrap.Unwrap(kek, existing.WrappedDataKey));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(kek);
        }
    }

    private static byte[] FindKek(CryptoMeta existing, ResolveDataKeyInput input)
    {
        if (input.Mode == KeyMode.Keychain && input.Keychain is null)
            throw new InvalidOperationException(KeychainModeWithoutBackend);
        var candidates = new List<KeyCandidate>(2);
        byte[]? matched = null;
        try
        {
            if (input.Mode != KeyMode.Keychain)
            {
                var (candidate, kek) = ProbeFile(input.KeyPath);
                candidates.Add(candidate);
                matched = Keep(matched, candidate, kek, existing);
            }
            if (input.Mode != KeyMode.File && input.Keychain is { } keychain)
            {
                var (candidate, kek) = ProbeKeychain(keychain);
                candidates.Add(candidate);
                matched = Keep(matched, candidate, kek, existing);
            }
            return matched ?? throw Refuse(existing, candidates);
        }
        catch
        {
            if (matched is not null)
                CryptographicOperations.ZeroMemory(matched);
            throw;
        }
    }

    private static Exception Refuse(CryptoMeta existing, List<KeyCandidate> candidates)
    {
        if (existing.KeySource != "file")
        {
            foreach (var candidate in candidates)
            {
                if (candidate.Source == existing.KeySource && candidate.Status == KeychainStatus.Unreachable)
                    return new KeychainUnreachableException(existing.KeySource, existing.KeyId, candidates);
            }
        }
        return new KeyResolutionRefusedException(existing.KeySource, existing.KeyId, candidates);
    }

    private static byte[]? Keep(byte[]? matched, KeyCandidate candidate, byte[]? kek, CryptoMeta existing)
    {
        if (kek is null)
            return matched;
        if (matched is null && candidate is { Status: KeychainStatus.Found } && candidate.KeyId == existing.KeyId)
            return kek;
        CryptographicOperations.ZeroMemory(kek);
        return matched;
    }

    private static (KeyCandidate Candidate, byte[]? Kek) ProbeFile(string keyPath)
    {
        try
        {
            var read = KeyFile.Read(keyPath);
            return (new KeyCandidate("file", KeychainStatus.Found, read.KeyId), Convert.FromBase64String(read.KeyBase64.Reveal()));
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            return (new KeyCandidate("file", KeychainStatus.Absent), null);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return (new KeyCandidate("file", KeychainStatus.Unreachable), null);
        }
    }

    private static (KeyCandidate Candidate, byte[]? Kek) ProbeKeychain(IKeychainBackend keychain)
    {
        var source = keychain.SourceLabel ?? KeychainLabel;
        try
        {
            var result = keychain.Lookup();
            if (result is { Status: KeychainStatus.Found, Key: { } key })
            {
                var kek = Convert.FromBase64String(key.Reveal());
                return (new KeyCandidate(source, KeychainStatus.Found, KeyFingerprint.Of(kek)), kek);
            }
            return (new KeyCandidate(source, result.Status == KeychainStatus.Absent ? KeychainStatus.Absent : KeychainStatus.Unreachable), null);
        }
        catch (FormatException)
        {
            return (new KeyCandidate(source, KeychainStatus.Found), null);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            return (new KeyCandidate(source, KeychainStatus.Unreachable), null);
        }
    }

    private static ResolvedKey MintFresh(ResolveDataKeyInput input, IRandomSource random)
    {
        var dataKey = Draw(random, KeyBytes);
        var warnings = new List<string>(1);
        try
        {
            if (input.Mode == KeyMode.File)
                return MintViaFile(input.KeyPath, dataKey, warnings, random);
            if (input.Mode == KeyMode.Keychain)
                return input.Keychain is { } required
                    ? MintViaKeychain(required, dataKey, strict: true, random)!
                    : throw new InvalidOperationException(KeychainModeWithoutBackend);
            if (input.Keychain is { } keychain)
            {
                if (MintViaKeychain(keychain, dataKey, strict: false, random) is { } minted)
                    return minted;
                warnings.Add("keychain unreachable — falling back to the file key-encryption key");
            }
            return MintViaFile(input.KeyPath, dataKey, warnings, random);
        }
        catch
        {
            CryptographicOperations.ZeroMemory(dataKey);
            throw;
        }
    }

    private static ResolvedKey MintViaFile(string keyPath, byte[] dataKey, List<string> warnings, IRandomSource random)
    {
        var kek = Draw(random, KeyBytes);
        byte[]? actual = null;
        try
        {
            var written = KeyFile.Mint(keyPath, kek, KeyFingerprint.Of(kek));
            actual = Convert.FromBase64String(written.KeyBase64.Reveal());
            return Minted(written.KeyId, "file", actual, dataKey, warnings, random);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(kek);
            if (actual is not null)
                CryptographicOperations.ZeroMemory(actual);
        }
    }

    private static ResolvedKey? MintViaKeychain(IKeychainBackend keychain, byte[] dataKey, bool strict, IRandomSource random)
    {
        var source = keychain.SourceLabel ?? KeychainLabel;
        KeychainLookup probe;
        try
        {
            probe = keychain.Lookup();
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            probe = KeychainLookup.Unreachable;
        }
        if (probe.Status == KeychainStatus.Found)
            throw new KeychainEntryExistsException(source);
        var kek = Draw(random, KeyBytes);
        try
        {
            var stored = probe.Status == KeychainStatus.Absent ? keychain.Store(Convert.ToBase64String(kek)) : StoreOutcome.Unreachable;
            if (stored == StoreOutcome.Stored)
                return Minted(KeyFingerprint.Of(kek), source, kek, dataKey, [], random);
            return strict ? throw new InvalidOperationException(KeychainMintUnreachable) : null;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(kek);
        }
    }

    private static ResolvedKey Minted(string keyId, string source, byte[] kek, byte[] dataKey, IReadOnlyList<string> warnings, IRandomSource random)
    {
        var nonce = Draw(random, CipherBox.NonceBytes);
        var meta = new CryptoMeta(FormatVersion, keyId, source, DataKeyWrap.Wrap(kek, dataKey, nonce));
        return new ResolvedKey(true, meta, warnings, dataKey);
    }

    private static byte[] Draw(IRandomSource random, int size)
    {
        var bytes = new byte[size];
        random.Fill(bytes);
        return bytes;
    }
}
