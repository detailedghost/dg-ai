using System.Security.Cryptography;
using Dg.Core.Credentials;
using Org.BouncyCastle.Crypto;
using Org.BouncyCastle.Crypto.Parameters;

namespace Dg.Daemon.DgDb;

/// <summary>Opens a small age file for a post-quantum identity in process: one last STREAM chunk of at most 4,096 bytes.</summary>
public sealed class AgeUnwrapper : IAgeUnwrapper
{
    public const int MaxPlaintextBytes = 4096;

    private const int NonceBytes = 16;
    private const int TagBytes = 16;
    private const int MacBytes = 32;

    public byte[] Unwrap(ReadOnlySpan<byte> wrapped, Secret identity)
    {
        ArgumentNullException.ThrowIfNull(identity);
        using var key = AgeKey.FromIdentity(identity.Reveal()) ?? throw new AgeException(AgeTexts.BadIdentity);
        Span<byte> fileKey = stackalloc byte[AgeKey.FileKeyBytes];
        try
        {
            return Open(wrapped, key, fileKey);
        }
        catch (Exception ex) when (ex is not (AgeException or OutOfMemoryException))
        {
            throw new AgeException(AgeTexts.Invalid);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(fileKey);
        }
    }

    private static byte[] Open(ReadOnlySpan<byte> wrapped, AgeKey key, Span<byte> fileKey)
    {
        var header = AgeFile.Parse(wrapped);
        if (!FindFileKey(header, key, fileKey))
            throw new AgeException(AgeTexts.NoMatch);
        CheckMac(wrapped[..header.SignedLength], header.Mac, fileKey);
        return OpenPayload(wrapped[header.PayloadOffset..], fileKey);
    }

    private static bool FindFileKey(AgeHeader header, AgeKey key, Span<byte> fileKey)
    {
        foreach (var stanza in header.Stanzas)
        {
            if (key.TryOpen(stanza, fileKey))
                return true;
        }
        return false;
    }

    private static void CheckMac(ReadOnlySpan<byte> signed, byte[] expected, ReadOnlySpan<byte> fileKey)
    {
        Span<byte> macKey = stackalloc byte[MacBytes];
        Span<byte> actual = stackalloc byte[MacBytes];
        try
        {
            HKDF.DeriveKey(HashAlgorithmName.SHA256, fileKey, macKey, [], "header"u8);
            HMACSHA256.HashData(macKey, signed, actual);
            if (!CryptographicOperations.FixedTimeEquals(actual, expected))
                throw new AgeException(AgeTexts.Invalid);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(macKey);
            CryptographicOperations.ZeroMemory(actual);
        }
    }

    private static byte[] OpenPayload(ReadOnlySpan<byte> payload, ReadOnlySpan<byte> fileKey)
    {
        if (payload.Length < NonceBytes + TagBytes)
            throw new AgeException(AgeTexts.Invalid);
        var sealedBytes = payload[NonceBytes..];
        if (sealedBytes.Length - TagBytes > MaxPlaintextBytes)
            throw new AgeException(AgeTexts.WrongLength);
        var streamKey = new byte[32];
        var chunkNonce = new byte[12];
        var plain = new byte[sealedBytes.Length - TagBytes];
        try
        {
            HKDF.DeriveKey(HashAlgorithmName.SHA256, fileKey, streamKey, payload[..NonceBytes], "payload"u8);
            chunkNonce[^1] = 1;
            var aead = new Org.BouncyCastle.Crypto.Modes.ChaCha20Poly1305();
            aead.Init(false, new ParametersWithIV(new KeyParameter(streamKey), chunkNonce));
            var input = sealedBytes.ToArray();
            var count = aead.ProcessBytes(input, 0, input.Length, plain, 0);
            aead.DoFinal(plain, count);
            var result = plain;
            plain = [];
            return result;
        }
        catch (InvalidCipherTextException)
        {
            throw new AgeException(AgeTexts.Invalid);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(streamKey);
            CryptographicOperations.ZeroMemory(plain);
        }
    }
}
