using System.Buffers;
using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using NBitcoin.Secp256k1;
using HKDF = System.Security.Cryptography.HKDF;
using HMACSHA256 = System.Security.Cryptography.HMACSHA256;

namespace Dg.Phone.Crypto;

public static class Nip44
{
    public const int ConversationKeySize = 32;
    public const int NonceSize = 32;
    public const int MaxPlaintextSize = 1 << 30;
    private const int MacSize = 32;
    private const int MinPayloadChars = 132;
    private const int MinDataBytes = 99;
    private const int ExtendedPrefixThreshold = 65536;
    private static readonly SearchValues<char> Base64Chars = SearchValues.Create(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/="
    );
    private static ReadOnlySpan<byte> Salt => "nip44-v2"u8;

    public static byte[] GetConversationKey(
        ReadOnlySpan<byte> privateKey,
        ReadOnlySpan<byte> publicKeyX
    )
    {
        if (
            privateKey.Length != Schnorr.SecretKeySize
            || publicKeyX.Length != Schnorr.PublicKeySize
            || !ECPrivKey.TryCreate(privateKey, out var secret)
        )
            throw new NostrCryptoException(NostrCryptoException.InvalidKey);
        using (secret)
        {
            Span<byte> evenKey = stackalloc byte[33];
            evenKey[0] = 2;
            publicKeyX.CopyTo(evenKey[1..]);
            if (!Context.Instance.TryCreatePubKey(evenKey, out _, out var peer))
                throw new NostrCryptoException(NostrCryptoException.InvalidKey);
            var shared = peer.GetSharedPubkey(secret);
            Span<byte> compressed = stackalloc byte[33];
            shared.WriteToSpan(true, compressed, out _);
            var key = new byte[ConversationKeySize];
            HMACSHA256.HashData(Salt, compressed[1..], key);
            compressed.Clear();
            return key;
        }
    }

    public static int CalcPaddedLength(int length)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(length, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(length, MaxPlaintextSize);
        if (length <= 32)
            return 32;
        var nextPower = 1 << (32 - int.LeadingZeroCount(length - 1));
        var chunk = nextPower <= 256 ? 32 : nextPower / 8;
        return chunk * (((length - 1) / chunk) + 1);
    }

    public static string Encrypt(string plaintext, ReadOnlySpan<byte> conversationKey)
    {
        Span<byte> nonce = stackalloc byte[NonceSize];
        RandomNumberGenerator.Fill(nonce);
        return Encrypt(plaintext, conversationKey, nonce);
    }

    public static string Encrypt(
        string plaintext,
        ReadOnlySpan<byte> conversationKey,
        ReadOnlySpan<byte> nonce
    )
    {
        ArgumentNullException.ThrowIfNull(plaintext);
        ValidateKeys(conversationKey, nonce);
        var byteCount = Encoding.UTF8.GetByteCount(plaintext);
        if (byteCount < 1 || byteCount > MaxPlaintextSize)
            throw new NostrCryptoException(NostrCryptoException.InvalidPlaintextSize);

        var prefixLength = byteCount >= ExtendedPrefixThreshold ? 6 : 2;
        var paddedLength = CalcPaddedLength(byteCount);
        var total = 1 + NonceSize + prefixLength + paddedLength + MacSize;
        var buffer = new byte[total];
        buffer[0] = 2;
        nonce.CopyTo(buffer.AsSpan(1, NonceSize));
        var body = buffer.AsSpan(1 + NonceSize, prefixLength + paddedLength);
        if (prefixLength == 2)
            BinaryPrimitives.WriteUInt16BigEndian(body, (ushort)byteCount);
        else
            BinaryPrimitives.WriteUInt32BigEndian(body[2..], (uint)byteCount);
        Encoding.UTF8.GetBytes(plaintext, body[prefixLength..]);

        Span<byte> keys = stackalloc byte[76];
        DeriveMessageKeys(conversationKey, nonce, keys);
        ChaCha20.Xor(keys[..32], keys[32..44], 0, body, body);
        var macInput = buffer.AsSpan(1, NonceSize + body.Length);
        HMACSHA256.HashData(keys[44..], macInput, buffer.AsSpan(total - MacSize));
        keys.Clear();
        return Convert.ToBase64String(buffer);
    }

    public static string Decrypt(string payload, ReadOnlySpan<byte> conversationKey)
    {
        ArgumentNullException.ThrowIfNull(payload);
        if (conversationKey.Length != ConversationKeySize)
            throw new NostrCryptoException(NostrCryptoException.InvalidKey);
        if (payload.Length < MinPayloadChars)
            throw new NostrCryptoException(NostrCryptoException.InvalidPayloadLength);
        if (payload[0] == '#')
            throw new NostrCryptoException(NostrCryptoException.UnknownVersion);

        if (payload.AsSpan().ContainsAnyExcept(Base64Chars))
            throw new NostrCryptoException(NostrCryptoException.InvalidBase64);
        var data = new byte[(payload.Length * 3 / 4) + 3];
        if (!Convert.TryFromBase64String(payload, data, out var written))
            throw new NostrCryptoException(NostrCryptoException.InvalidBase64);
        if (written < MinDataBytes)
            throw new NostrCryptoException(NostrCryptoException.InvalidPayloadLength);
        if (data[0] != 2)
            throw new NostrCryptoException(NostrCryptoException.UnknownVersion);

        var nonce = data.AsSpan(1, NonceSize);
        var ciphertext = data.AsSpan(1 + NonceSize, written - 1 - NonceSize - MacSize);
        var mac = data.AsSpan(written - MacSize, MacSize);

        Span<byte> keys = stackalloc byte[76];
        DeriveMessageKeys(conversationKey, nonce, keys);
        Span<byte> expected = stackalloc byte[MacSize];
        HMACSHA256.HashData(keys[44..], data.AsSpan(1, NonceSize + ciphertext.Length), expected);
        if (!CryptographicOperations.FixedTimeEquals(expected, mac))
        {
            keys.Clear();
            throw new NostrCryptoException(NostrCryptoException.InvalidMac);
        }

        ChaCha20.Xor(keys[..32], keys[32..44], 0, ciphertext, ciphertext);
        keys.Clear();
        try
        {
            return Unpad(ciphertext);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(data);
        }
    }

    private static void ValidateKeys(ReadOnlySpan<byte> conversationKey, ReadOnlySpan<byte> nonce)
    {
        if (conversationKey.Length != ConversationKeySize || nonce.Length != NonceSize)
            throw new NostrCryptoException(NostrCryptoException.InvalidKey);
    }

    private static void DeriveMessageKeys(
        ReadOnlySpan<byte> conversationKey,
        ReadOnlySpan<byte> nonce,
        Span<byte> keys
    ) => HKDF.Expand(HashAlgorithmName.SHA256, conversationKey, keys, nonce);

    private static string Unpad(ReadOnlySpan<byte> padded)
    {
        int length;
        int prefix;
        var first = BinaryPrimitives.ReadUInt16BigEndian(padded);
        if (first == 0)
        {
            var extended = BinaryPrimitives.ReadUInt32BigEndian(padded[2..]);
            if (extended < ExtendedPrefixThreshold || extended > int.MaxValue)
                throw new NostrCryptoException(NostrCryptoException.InvalidPadding);
            length = (int)extended;
            prefix = 6;
        }
        else
        {
            length = first;
            prefix = 2;
        }
        if (
            length < 1
            || padded.Length - prefix < length
            || padded.Length != prefix + CalcPaddedLength(length)
        )
            throw new NostrCryptoException(NostrCryptoException.InvalidPadding);
        var text = padded.Slice(prefix, length);
        if (text.StartsWith(Encoding.UTF8.Preamble))
            text = text[Encoding.UTF8.Preamble.Length..];
        return Encoding.UTF8.GetString(text);
    }
}
