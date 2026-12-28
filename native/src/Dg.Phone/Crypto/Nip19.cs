using Dg.Core.Credentials;

namespace Dg.Phone.Crypto;

public static class Nip19
{
    public static string EncodeNsec(ReadOnlySpan<byte> secretKey) => Encode("nsec", secretKey);

    public static string EncodeNpub(ReadOnlySpan<byte> publicKey) => Encode("npub", publicKey);

    public static byte[] DecodeNsec(string value) => Decode("nsec", value);

    public static byte[] DecodeNpub(string value) => Decode("npub", value);

    private static string Encode(string hrp, ReadOnlySpan<byte> data) =>
        data.Length == Bech32.PayloadBytes
            ? Bech32.Encode32(hrp, data)
            : throw new NostrCryptoException(NostrCryptoException.InvalidBech32);

    private static byte[] Decode(string expectedHrp, string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        var result = new byte[Bech32.PayloadBytes];
        return Bech32.TryDecode32(expectedHrp, value, result) ? result : throw new NostrCryptoException(NostrCryptoException.InvalidBech32);
    }
}
