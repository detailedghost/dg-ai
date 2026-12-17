using System.Security.Cryptography;
using Dg.Core.Credentials;
using Dg.Core.Files;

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

/// <summary>Unwraps <c>core_meta.dek_wrapped</c> with <c>age -d</c>; it never makes or wraps a key.</summary>
public sealed class DekUnwrap
{
    public const int DekBytes = 32;
    public const string WrappedKey = "dek_wrapped";

    private const string WrongLength = "the wrapped data key has the wrong length";
    private const string NoWrappedKey = "dg.db holds no wrapped data key; run the install step first";
    private const string Redacted = "[redacted]";
    private const int KeyIdChars = 16;
    private const int FolderNameBytes = 8;

    private readonly IAgeRunner _runner;

    public DekUnwrap(IAgeRunner runner)
    {
        ArgumentNullException.ThrowIfNull(runner);
        _runner = runner;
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
        var name = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(FolderNameBytes));
        var folder = Path.Combine(Path.GetTempPath(), $"dg-age-{name}");
        PrivateFile.CreateNewDirectory(folder);
        byte[]? output = null;
        try
        {
            var file = Path.Combine(folder, "in.age");
            PrivateFile.Create(file, wrapped);
            var result = _runner.Run(["-d", "-i", "-", file], identity.Reveal() + "\n");
            output = result.Stdout;
            if (result.Overflowed)
                throw new AgeException(WrongLength);
            if (result.Code != 0)
                throw new AgeException("age decrypt failed: " + FirstLine(result.Stderr, identity));
            if (output.Length != DekBytes)
                throw new AgeException(WrongLength);
            var dek = new UnwrappedDek(output);
            output = null;
            return dek;
        }
        finally
        {
            if (output is not null)
                CryptographicOperations.ZeroMemory(output);
            RemoveFolder(folder);
        }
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

    private static string FirstLine(string stderr, Secret identity)
    {
        var text = stderr.Trim();
        var end = text.IndexOf('\n');
        var line = end < 0 ? text : text[..end];
        var secret = identity.Reveal();
        return secret.Length == 0 ? line : line.Replace(secret, Redacted, StringComparison.Ordinal);
    }

    private static void RemoveFolder(string folder)
    {
        try
        {
            Directory.Delete(folder, recursive: true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }
}
