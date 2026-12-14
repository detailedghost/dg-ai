using System.Buffers;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace Dg.Daemon.Crypto;

public sealed class CipherBox : IDisposable
{
    public const int NonceBytes = 12;
    public const int TagBytes = 16;
    private const int StackLimit = 1024;
    internal const string AuthenticationFailed = "Unsupported state or unable to authenticate data";

    private readonly AesGcm _gcm;
    private readonly IRandomSource _random;
    private long _decryptCount;

    public CipherBox(ReadOnlySpan<byte> dataKey, IRandomSource random)
    {
        ArgumentNullException.ThrowIfNull(random);
        if (dataKey.Length != 32)
            throw new EnvelopeException("Invalid key length");
        _gcm = new AesGcm(dataKey, TagBytes);
        _random = random;
    }

    public long DecryptCount => Interlocked.Read(ref _decryptCount);

    public Envelope EncryptRecord(string plaintext, ReadOnlySpan<byte> aad)
    {
        ArgumentNullException.ThrowIfNull(plaintext);
        var length = Encoding.UTF8.GetByteCount(plaintext);
        var rented = length > StackLimit ? ArrayPool<byte>.Shared.Rent(length) : null;
        Span<byte> bytes = rented is null ? stackalloc byte[StackLimit] : rented;
        try
        {
            var written = Encoding.UTF8.GetBytes(plaintext, bytes);
            return EncryptBytes(bytes[..written], aad);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes[..length]);
            if (rented is not null)
                ArrayPool<byte>.Shared.Return(rented);
        }
    }

    public Envelope EncryptBytes(ReadOnlySpan<byte> plaintext, ReadOnlySpan<byte> aad)
    {
        var nonce = new byte[NonceBytes];
        _random.Fill(nonce);
        var ciphertext = new byte[plaintext.Length];
        var tag = new byte[TagBytes];
        _gcm.Encrypt(nonce, plaintext, ciphertext, tag, aad);
        return new Envelope(ciphertext, nonce, tag);
    }

    public void SealInPlace(Span<byte> data, Span<byte> nonce, Span<byte> tag, ReadOnlySpan<byte> aad)
    {
        _random.Fill(nonce[..NonceBytes]);
        _gcm.Encrypt(nonce[..NonceBytes], data, data, tag[..TagBytes], aad);
    }

    public void OpenInPlace(Span<byte> data, ReadOnlySpan<byte> nonce, ReadOnlySpan<byte> tag, ReadOnlySpan<byte> aad) =>
        Open(data, nonce, tag, aad, data);

    public byte[] Decrypt(ReadOnlySpan<byte> ciphertext, ReadOnlySpan<byte> nonce, ReadOnlySpan<byte> tag, ReadOnlySpan<byte> aad)
    {
        var plaintext = new byte[ciphertext.Length];
        Open(ciphertext, nonce, tag, aad, plaintext);
        return plaintext;
    }

    public string DecryptText(ReadOnlySpan<byte> ciphertext, ReadOnlySpan<byte> nonce, ReadOnlySpan<byte> tag, ReadOnlySpan<byte> aad)
    {
        var rented = ciphertext.Length > StackLimit ? ArrayPool<byte>.Shared.Rent(ciphertext.Length) : null;
        Span<byte> buffer = rented is null ? stackalloc byte[StackLimit] : rented;
        var plaintext = buffer[..ciphertext.Length];
        try
        {
            Open(ciphertext, nonce, tag, aad, plaintext);
            return Encoding.UTF8.GetString(plaintext);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plaintext);
            if (rented is not null)
                ArrayPool<byte>.Shared.Return(rented);
        }
    }

    public void Dispose() => _gcm.Dispose();

    private void Open(ReadOnlySpan<byte> ciphertext, ReadOnlySpan<byte> nonce, ReadOnlySpan<byte> tag, ReadOnlySpan<byte> aad, Span<byte> plaintext)
    {
        Interlocked.Increment(ref _decryptCount);
        if (nonce.Length != NonceBytes)
            throw new EnvelopeException(
                $"decryptRecord: IV must be {NonceBytes} bytes, got {nonce.Length.ToString(CultureInfo.InvariantCulture)} — createCipheriv/createDecipheriv accept 8/16/32-byte IVs without complaint"
            );
        if (tag.Length != TagBytes)
            throw new EnvelopeException($"Invalid authentication tag length: {tag.Length.ToString(CultureInfo.InvariantCulture)}");
        try
        {
            _gcm.Decrypt(nonce, ciphertext, tag, plaintext, aad);
        }
        catch (CryptographicException)
        {
            throw new EnvelopeException(AuthenticationFailed);
        }
    }
}
