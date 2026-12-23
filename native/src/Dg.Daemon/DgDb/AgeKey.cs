using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using Dg.Core.Credentials;
using Org.BouncyCastle.Crypto.Digests;
using Org.BouncyCastle.Crypto.Kems;
using Org.BouncyCastle.Crypto.Modes;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Math.EC.Rfc7748;

namespace Dg.Daemon.DgDb;

/// <summary>The post-quantum age identity expanded for opening <c>mlkem768x25519</c> stanzas; <see cref="Dispose"/> clears the X25519 scalar but cannot clear the BouncyCastle ML-KEM key.</summary>
internal sealed class AgeKey : IDisposable
{
    public const int FileKeyBytes = 16;

    private const string IdentityHrp = "age-secret-key-pq-";
    private const int SeedBytes = 32;
    private const int ExpandedBytes = 96;
    private const int MlKemSeedBytes = 64;
    private const int MlKemCipherBytes = 1088;
    private const int ShareBytes = 1120;
    private const int ShareChars = 1494;
    private const int BodyBytes = 32;
    private const int KeyBytes = 32;
    private const int NonceBytes = 12;
    private const int SharedBytes = 32;
    private static ReadOnlySpan<byte> Suite => [0x48, 0x50, 0x4b, 0x45, 0x64, 0x7a, 0x00, 0x01, 0x00, 0x03];
    private static ReadOnlySpan<byte> Combiner => @"\.//^\"u8;
    private static ReadOnlySpan<byte> Info => "age-encryption.org/mlkem768x25519"u8;

    private readonly byte[] _x25519Secret;
    private readonly byte[] _x25519Public;
    private readonly MLKemDecapsulator _decapsulator;

    private AgeKey(byte[] x25519Secret, byte[] x25519Public, MLKemDecapsulator decapsulator)
    {
        _x25519Secret = x25519Secret;
        _x25519Public = x25519Public;
        _decapsulator = decapsulator;
    }

    /// <summary>Null when <paramref name="line"/> is not an upper-case post-quantum identity with a good checksum.</summary>
    public static AgeKey? FromIdentity(string line)
    {
        if (!PqIdentity.Is(line))
            return null;
        var seed = GC.AllocateArray<byte>(SeedBytes, pinned: true);
        var expanded = GC.AllocateArray<byte>(ExpandedBytes, pinned: true);
        var mlKemSeed = GC.AllocateArray<byte>(MlKemSeedBytes, pinned: true);
        var shake = new ShakeDigest(256);
        try
        {
            if (!Bech32.TryDecode32(IdentityHrp, line, seed))
                return null;
            shake.BlockUpdate(seed, 0, seed.Length);
            shake.OutputFinal(expanded, 0, expanded.Length);
            var decapsulator = new MLKemDecapsulator(MLKemParameters.ml_kem_768);
            expanded.AsSpan(0, MlKemSeedBytes).CopyTo(mlKemSeed);
            decapsulator.Init(MLKemPrivateKeyParameters.FromSeed(MLKemParameters.ml_kem_768, mlKemSeed));
            var secret = GC.AllocateArray<byte>(KeyBytes, pinned: true);
            expanded.AsSpan(MlKemSeedBytes).CopyTo(secret);
            var open = new byte[KeyBytes];
            X25519.ScalarMultBase(secret, 0, open, 0);
            return new AgeKey(secret, open, decapsulator);
        }
        finally
        {
            shake.Reset();
            CryptographicOperations.ZeroMemory(seed);
            CryptographicOperations.ZeroMemory(expanded);
            CryptographicOperations.ZeroMemory(mlKemSeed);
        }
    }

    /// <summary>True when the stanza opens to the file key. Throws the invalid text for a stanza shape typage refuses.</summary>
    public bool TryOpen(AgeStanza stanza, Span<byte> fileKey)
    {
        if (stanza.ArgumentCount != 2 || stanza.Share.Length != ShareChars || stanza.Body.Length != BodyBytes)
            throw new AgeException(AgeTexts.Invalid);
        Span<byte> text = stackalloc byte[ShareChars];
        Span<byte> share = stackalloc byte[ShareBytes];
        if (Encoding.ASCII.GetBytes(stanza.Share, text) != ShareChars || !AgeBase64.TryDecode(text, share))
            throw new AgeException(AgeTexts.Invalid);
        Span<byte> shared = stackalloc byte[SharedBytes];
        Span<byte> key = stackalloc byte[KeyBytes];
        Span<byte> nonce = stackalloc byte[NonceBytes];
        try
        {
            Combine(share, shared);
            Derive(shared, key, nonce);
            return Open(key, nonce, stanza.Body, fileKey);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(shared);
            CryptographicOperations.ZeroMemory(key);
            CryptographicOperations.ZeroMemory(nonce);
        }
    }

    public void Dispose()
    {
        CryptographicOperations.ZeroMemory(_x25519Secret);
        CryptographicOperations.ZeroMemory(_x25519Public);
    }

    private void Combine(ReadOnlySpan<byte> share, Span<byte> output)
    {
        var mlKem = new byte[SharedBytes];
        var x25519 = new byte[SharedBytes];
        var digest = new Sha3Digest(256);
        try
        {
            _decapsulator.Decapsulate(share[..MlKemCipherBytes].ToArray(), 0, MlKemCipherBytes, mlKem, 0, SharedBytes);
            X25519.ScalarMult(_x25519Secret, share[MlKemCipherBytes..].ToArray(), x25519);
            if (CryptographicOperations.FixedTimeEquals(x25519, new byte[SharedBytes]))
                throw new AgeException(AgeTexts.Invalid);
            digest.BlockUpdate(mlKem, 0, SharedBytes);
            digest.BlockUpdate(x25519, 0, SharedBytes);
            digest.BlockUpdate(share[MlKemCipherBytes..].ToArray(), 0, SharedBytes);
            digest.BlockUpdate(_x25519Public, 0, SharedBytes);
            digest.BlockUpdate(Combiner.ToArray(), 0, Combiner.Length);
            var result = new byte[SharedBytes];
            digest.DoFinal(result, 0);
            result.CopyTo(output);
            CryptographicOperations.ZeroMemory(result);
        }
        finally
        {
            digest.Reset();
            CryptographicOperations.ZeroMemory(mlKem);
            CryptographicOperations.ZeroMemory(x25519);
        }
    }

    private static void Derive(ReadOnlySpan<byte> shared, Span<byte> key, Span<byte> nonce)
    {
        Span<byte> pskIdHash = stackalloc byte[32];
        Span<byte> infoHash = stackalloc byte[32];
        Span<byte> context = stackalloc byte[1 + 32 + 32];
        Span<byte> secret = stackalloc byte[32];
        try
        {
            LabeledExtract([], "psk_id_hash"u8, [], pskIdHash);
            LabeledExtract([], "info_hash"u8, Info, infoHash);
            context[0] = 0;
            pskIdHash.CopyTo(context[1..]);
            infoHash.CopyTo(context[33..]);
            LabeledExtract(shared, "secret"u8, [], secret);
            LabeledExpand(secret, "key"u8, context, key);
            LabeledExpand(secret, "base_nonce"u8, context, nonce);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(secret);
        }
    }

    private static void LabeledExtract(ReadOnlySpan<byte> salt, ReadOnlySpan<byte> label, ReadOnlySpan<byte> ikm, Span<byte> prk)
    {
        Span<byte> labeled = stackalloc byte[7 + 10 + label.Length + ikm.Length];
        var offset = Append(labeled, 0, "HPKE-v1"u8);
        offset = Append(labeled, offset, Suite);
        offset = Append(labeled, offset, label);
        offset = Append(labeled, offset, ikm);
        HKDF.Extract(HashAlgorithmName.SHA256, labeled[..offset], salt, prk);
        CryptographicOperations.ZeroMemory(labeled);
    }

    private static void LabeledExpand(ReadOnlySpan<byte> prk, ReadOnlySpan<byte> label, ReadOnlySpan<byte> context, Span<byte> output)
    {
        Span<byte> length = stackalloc byte[2];
        BinaryPrimitives.WriteUInt16BigEndian(length, (ushort)output.Length);
        Span<byte> labeled = stackalloc byte[2 + 7 + 10 + label.Length + context.Length];
        var offset = Append(labeled, 0, length);
        offset = Append(labeled, offset, "HPKE-v1"u8);
        offset = Append(labeled, offset, Suite);
        offset = Append(labeled, offset, label);
        offset = Append(labeled, offset, context);
        HKDF.Expand(HashAlgorithmName.SHA256, prk, output, labeled[..offset]);
    }

    private static int Append(Span<byte> destination, int offset, ReadOnlySpan<byte> part)
    {
        part.CopyTo(destination[offset..]);
        return offset + part.Length;
    }

    private static bool Open(ReadOnlySpan<byte> key, ReadOnlySpan<byte> nonce, ReadOnlySpan<byte> sealedBytes, Span<byte> plain)
    {
        var aead = new Org.BouncyCastle.Crypto.Modes.ChaCha20Poly1305();
        var keyCopy = key.ToArray();
        var nonceCopy = nonce.ToArray();
        var input = sealedBytes.ToArray();
        var output = new byte[input.Length - 16];
        try
        {
            aead.Init(false, new ParametersWithIV(new KeyParameter(keyCopy), nonceCopy));
            var count = aead.ProcessBytes(input, 0, input.Length, output, 0);
            aead.DoFinal(output, count);
            output.CopyTo(plain);
            return true;
        }
        catch (Org.BouncyCastle.Crypto.InvalidCipherTextException)
        {
            return false;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(keyCopy);
            CryptographicOperations.ZeroMemory(nonceCopy);
            CryptographicOperations.ZeroMemory(output);
        }
    }
}
