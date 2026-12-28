using System.Security.Cryptography;
using Dg.Core.Credentials;

namespace Dg.Daemon.DgDb;

/// <summary>The 32-byte data key in memory; <see cref="Dispose"/> clears it.</summary>
public sealed class UnwrappedDek : IDisposable
{
    private readonly byte[] _bytes;

    public UnwrappedDek(byte[] bytes)
    {
        ArgumentNullException.ThrowIfNull(bytes);
        _bytes = bytes;
    }

    public ReadOnlySpan<byte> Bytes => _bytes;

    public string KeyId => DekUnwrap.KeyId(_bytes);

    public void Dispose() => CryptographicOperations.ZeroMemory(_bytes);

    public override string ToString() => "[redacted]";
}

/// <summary>Unwraps <c>core_meta.dek_wrapped</c> in process; it never makes or wraps a key.</summary>
public sealed class DekUnwrap
{
    public const int DekBytes = 32;
    public const string WrappedKey = "dek_wrapped";

    private const string NoWrappedKey = "dg.db holds no wrapped data key; run the install step first";
    private const int KeyIdChars = 16;

    private readonly IAgeUnwrapper _unwrapper;

    public DekUnwrap(IAgeUnwrapper unwrapper)
    {
        ArgumentNullException.ThrowIfNull(unwrapper);
        _unwrapper = unwrapper;
    }

    /// <summary>Matches <c>dekId</c> in <c>dek.ts</c>: 16 hex characters of a keyed HMAC-SHA256.</summary>
    public static string KeyId(ReadOnlySpan<byte> dek) =>
        Convert.ToHexStringLower(HMACSHA256.HashData("dg-dek-id-v1"u8, dek))[..KeyIdChars];

    public UnwrappedDek Unwrap(DgDb db, Secret identity)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(identity);
        return StoredWrapped(db) is { } wrapped ? Unwrap(wrapped, identity) : throw new AgeException(NoWrappedKey);
    }

    public UnwrappedDek Unwrap(ReadOnlySpan<byte> wrapped, Secret identity)
    {
        ArgumentNullException.ThrowIfNull(identity);
        var output = _unwrapper.Unwrap(wrapped, identity);
        if (output.Length != DekBytes)
        {
            CryptographicOperations.ZeroMemory(output);
            throw new AgeException(AgeTexts.WrongLength);
        }
        return new UnwrappedDek(output);
    }

    private static byte[]? StoredWrapped(DgDb db)
    {
        try
        {
            return db.ReadMeta(WrappedKey) is DgDbBlob blob ? blob.Value : null;
        }
        catch (InvalidDataException)
        {
            return null;
        }
    }
}
