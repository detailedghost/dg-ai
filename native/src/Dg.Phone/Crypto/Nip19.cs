using System.Text;

namespace Dg.Phone.Crypto;

public static class Nip19
{
    private const string Charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
    private static ReadOnlySpan<uint> Generator =>
        [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

    public static string EncodeNsec(ReadOnlySpan<byte> secretKey) => Encode("nsec", secretKey);

    public static string EncodeNpub(ReadOnlySpan<byte> publicKey) => Encode("npub", publicKey);

    public static byte[] DecodeNsec(string value) => Decode("nsec", value);

    public static byte[] DecodeNpub(string value) => Decode("npub", value);

    private static string Encode(string hrp, ReadOnlySpan<byte> data)
    {
        if (data.Length != 32)
            throw new NostrCryptoException(NostrCryptoException.InvalidBech32);
        Span<byte> words = stackalloc byte[52];
        ConvertBits(data, 8, 5, true, words);
        Span<byte> checksum = stackalloc byte[6];
        var polymod = Polymod(hrp, words, checksum) ^ 1;
        for (var i = 0; i < 6; i++)
            checksum[i] = (byte)((polymod >> (5 * (5 - i))) & 31);
        var builder = new StringBuilder(hrp.Length + 1 + 58).Append(hrp).Append('1');
        foreach (var word in words)
            builder.Append(Charset[word]);
        foreach (var word in checksum)
            builder.Append(Charset[word]);
        return builder.ToString();
    }

    private static byte[] Decode(string expectedHrp, string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        var lower = value.ToLowerInvariant();
        var separator = lower.LastIndexOf('1');
        if (
            separator != expectedHrp.Length
            || lower.Length != expectedHrp.Length + 1 + 52 + 6
            || !lower.StartsWith(expectedHrp, StringComparison.Ordinal)
            || (value != lower && value != value.ToUpperInvariant())
        )
            throw new NostrCryptoException(NostrCryptoException.InvalidBech32);

        Span<byte> words = stackalloc byte[58];
        for (var i = 0; i < 58; i++)
        {
            var index = Charset.IndexOf(lower[separator + 1 + i]);
            if (index < 0)
                throw new NostrCryptoException(NostrCryptoException.InvalidBech32);
            words[i] = (byte)index;
        }
        if (Polymod(expectedHrp, words[..52], words[52..]) != 1)
            throw new NostrCryptoException(NostrCryptoException.InvalidBech32);

        var result = new byte[32];
        if (!ConvertBits(words[..52], 5, 8, false, result))
            throw new NostrCryptoException(NostrCryptoException.InvalidBech32);
        return result;
    }

    private static uint Polymod(string hrp, ReadOnlySpan<byte> data, ReadOnlySpan<byte> trailing)
    {
        uint chk = 1;
        foreach (var c in hrp)
            chk = Step(chk, (uint)(c >> 5));
        chk = Step(chk, 0);
        foreach (var c in hrp)
            chk = Step(chk, (uint)(c & 31));
        foreach (var word in data)
            chk = Step(chk, word);
        foreach (var word in trailing)
            chk = Step(chk, word);
        return chk;
    }

    private static uint Step(uint chk, uint value)
    {
        var top = chk >> 25;
        chk = ((chk & 0x1ffffff) << 5) ^ value;
        for (var i = 0; i < 5; i++)
            if (((top >> i) & 1) != 0)
                chk ^= Generator[i];
        return chk;
    }

    private static bool ConvertBits(
        ReadOnlySpan<byte> data,
        int from,
        int to,
        bool pad,
        Span<byte> output
    )
    {
        var accumulator = 0;
        var bits = 0;
        var index = 0;
        var maxValue = (1 << to) - 1;
        foreach (var value in data)
        {
            accumulator = (accumulator << from) | value;
            bits += from;
            while (bits >= to)
            {
                bits -= to;
                output[index++] = (byte)((accumulator >> bits) & maxValue);
            }
            accumulator &= (1 << bits) - 1;
        }
        if (pad)
        {
            if (bits > 0)
                output[index] = (byte)((accumulator << (to - bits)) & maxValue);
            return true;
        }
        return bits < from && ((accumulator << (to - bits)) & maxValue) == 0;
    }
}
