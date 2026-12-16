using System.Security.Cryptography;
using System.Text;

namespace Dg.Daemon.Crypto;

public static class KeyFingerprint
{
    private const int Bytes = 16;
    private static readonly byte[] Salt = Encoding.UTF8.GetBytes("dg-chat-key-fingerprint-v1");

    public static string Of(ReadOnlySpan<byte> kek)
    {
        Span<byte> derived = stackalloc byte[Bytes];
        HKDF.DeriveKey(HashAlgorithmName.SHA256, kek, derived, Salt, []);
        return Convert.ToHexStringLower(derived);
    }
}
