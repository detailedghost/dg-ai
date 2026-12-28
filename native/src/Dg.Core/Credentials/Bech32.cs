using System.Security.Cryptography;
using System.Text;

namespace Dg.Core.Credentials;

/// <summary>Bech32 (checksum constant 1) for a 32-byte payload; the human-readable part is given in lower case.</summary>
public static class Bech32
{
    public const int PayloadBytes = 32;

    private const string Charset = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
    private const int PayloadWords = 52;
    private const int ChecksumWords = 6;

    private static ReadOnlySpan<uint> Generator => [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

    public static bool TryDecode32(ReadOnlySpan<char> hrp, ReadOnlySpan<char> value, Span<byte> output)
    {
        ArgumentOutOfRangeException.ThrowIfNotEqual(output.Length, PayloadBytes);
        if (!TryDecode(hrp, value, output))
        {
            CryptographicOperations.ZeroMemory(output);
            return false;
        }
        return true;
    }

    public static string Encode32(ReadOnlySpan<char> hrp, ReadOnlySpan<byte> data)
    {
        ArgumentOutOfRangeException.ThrowIfNotEqual(data.Length, PayloadBytes);
        Span<byte> words = stackalloc byte[PayloadWords];
        ConvertBits(data, 8, 5, true, words);
        var polymod = Polymod(hrp, words, stackalloc byte[ChecksumWords]) ^ 1;
        var builder = new StringBuilder(hrp.Length + 1 + PayloadWords + ChecksumWords).Append(hrp).Append('1');
        foreach (var word in words)
            builder.Append(Charset[word]);
        for (var i = 0; i < ChecksumWords; i++)
            builder.Append(Charset[(int)((polymod >> (5 * (ChecksumWords - 1 - i))) & 31)]);
        return builder.ToString();
    }

    private static bool TryDecode(ReadOnlySpan<char> hrp, ReadOnlySpan<char> value, Span<byte> output)
    {
        if (value.Length != hrp.Length + 1 + PayloadWords + ChecksumWords)
            return false;
        var lower = false;
        var upper = false;
        foreach (var c in value)
        {
            if (c is < '!' or > '~')
                return false;
            lower |= c is >= 'a' and <= 'z';
            upper |= c is >= 'A' and <= 'Z';
        }
        if (lower && upper)
            return false;
        for (var i = 0; i < hrp.Length; i++)
        {
            if (Fold(value[i]) != hrp[i])
                return false;
        }
        if (value[hrp.Length] != '1')
            return false;
        Span<byte> words = stackalloc byte[PayloadWords + ChecksumWords];
        for (var i = 0; i < words.Length; i++)
        {
            var index = Charset.AsSpan().IndexOf(Fold(value[hrp.Length + 1 + i]));
            if (index < 0)
                return false;
            words[i] = (byte)index;
        }
        if (Polymod(hrp, words[..PayloadWords], words[PayloadWords..]) != 1)
            return false;
        return ConvertBits(words[..PayloadWords], 5, 8, false, output);
    }

    private static char Fold(char c) => c is >= 'A' and <= 'Z' ? (char)(c + ('a' - 'A')) : c;

    private static uint Polymod(ReadOnlySpan<char> hrp, ReadOnlySpan<byte> data, ReadOnlySpan<byte> trailing)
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
        {
            if (((top >> i) & 1) != 0)
                chk ^= Generator[i];
        }
        return chk;
    }

    private static bool ConvertBits(ReadOnlySpan<byte> data, int from, int to, bool pad, Span<byte> output)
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
