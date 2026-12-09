using System.Security.Cryptography;
using NBitcoin.Secp256k1;

namespace Dg.Phone.Crypto;

public static class Schnorr
{
    public const int SecretKeySize = 32;
    public const int PublicKeySize = 32;
    public const int SignatureSize = 64;
    public const int MessageSize = 32;

    public static byte[] GetPublicKey(ReadOnlySpan<byte> secretKey)
    {
        using var secret = LoadSecret(secretKey);
        var result = new byte[PublicKeySize];
        secret.CreateXOnlyPubKey().WriteToSpan(result);
        return result;
    }

    public static byte[] Sign(ReadOnlySpan<byte> message, ReadOnlySpan<byte> secretKey)
    {
        Span<byte> aux = stackalloc byte[32];
        RandomNumberGenerator.Fill(aux);
        return Sign(message, secretKey, aux);
    }

    public static byte[] Sign(
        ReadOnlySpan<byte> message,
        ReadOnlySpan<byte> secretKey,
        ReadOnlySpan<byte> aux
    )
    {
        if (message.Length != MessageSize || aux.Length != 32)
            throw new NostrCryptoException(NostrCryptoException.InvalidSignature);
        using var secret = LoadSecret(secretKey);
        var signature = secret.SignBIP340(message, aux.ToArray());
        var result = new byte[SignatureSize];
        signature.WriteToSpan(result);
        return result;
    }

    public static bool Verify(
        ReadOnlySpan<byte> signature,
        ReadOnlySpan<byte> message,
        ReadOnlySpan<byte> publicKey
    ) =>
        signature.Length == SignatureSize
        && message.Length == MessageSize
        && ECXOnlyPubKey.TryCreate(publicKey, out var key)
        && SecpSchnorrSignature.TryCreate(signature, out var parsed)
        && key.SigVerifyBIP340(parsed, message);

    private static ECPrivKey LoadSecret(ReadOnlySpan<byte> secretKey) =>
        secretKey.Length == SecretKeySize && ECPrivKey.TryCreate(secretKey, out var secret)
            ? secret
            : throw new NostrCryptoException(NostrCryptoException.InvalidKey);
}
