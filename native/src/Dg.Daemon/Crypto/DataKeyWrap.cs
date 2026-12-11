using System.Globalization;
using System.Security.Cryptography;

namespace Dg.Daemon.Crypto;

public static class DataKeyWrap
{
    private const int NonceBytes = CipherBox.NonceBytes;
    private const int TagBytes = CipherBox.TagBytes;

    public static byte[] Wrap(ReadOnlySpan<byte> kek, ReadOnlySpan<byte> dataKey, ReadOnlySpan<byte> nonce)
    {
        var blob = new byte[NonceBytes + TagBytes + dataKey.Length];
        nonce[..NonceBytes].CopyTo(blob);
        using var gcm = Open(kek);
        gcm.Encrypt(nonce[..NonceBytes], dataKey, blob.AsSpan(NonceBytes + TagBytes), blob.AsSpan(NonceBytes, TagBytes));
        return blob;
    }

    public static byte[] Unwrap(ReadOnlySpan<byte> kek, ReadOnlySpan<byte> wrapped)
    {
        if (wrapped.Length == 0)
            throw new EnvelopeException("Invalid initialization vector");
        var tagLength = Math.Clamp(wrapped.Length - NonceBytes, 0, TagBytes);
        if (tagLength != TagBytes)
            throw new EnvelopeException($"Invalid authentication tag length: {tagLength.ToString(CultureInfo.InvariantCulture)}");
        using var gcm = Open(kek);
        var plaintext = new byte[wrapped.Length - NonceBytes - TagBytes];
        try
        {
            gcm.Decrypt(wrapped[..NonceBytes], wrapped[(NonceBytes + TagBytes)..], wrapped.Slice(NonceBytes, TagBytes), plaintext);
        }
        catch (CryptographicException)
        {
            throw new EnvelopeException(CipherBox.AuthenticationFailed);
        }
        return plaintext;
    }

    private static AesGcm Open(ReadOnlySpan<byte> kek) =>
        kek.Length == 32 ? new AesGcm(kek, TagBytes) : throw new EnvelopeException("Invalid key length");
}
