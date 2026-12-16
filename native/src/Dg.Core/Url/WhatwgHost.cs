using System.Globalization;
using System.Text;

namespace Dg.Core.Url;

internal static class WhatwgHost
{
    public static bool TryParse(string input, out string host)
    {
        host = string.Empty;
        if (input.Length == 0)
            return false;
        if (input[0] == '[')
        {
            if (input[^1] != ']' || !TryParseIpv6(input.AsSpan(1, input.Length - 2), out var pieces))
                return false;
            host = $"[{SerializeIpv6(pieces)}]";
            return true;
        }
        if (!TryToAscii(PercentDecode(input), out var ascii) || ascii.Length == 0)
            return false;
        foreach (var c in ascii)
        {
            if (IsForbiddenDomain(c))
                return false;
        }
        if (!EndsInANumber(ascii))
        {
            host = ascii;
            return true;
        }
        if (!TryParseIpv4(ascii, out var address))
            return false;
        host = $"{address >> 24}.{(address >> 16) & 0xFF}.{(address >> 8) & 0xFF}.{address & 0xFF}";
        return true;
    }

    private static bool IsForbiddenDomain(char c) =>
        c <= 0x20 || c == 0x7F || c is '#' or '%' or '/' or ':' or '<' or '>' or '?' or '@' or '[' or '\\' or ']' or '^' or '|';

    private static string PercentDecode(string text)
    {
        if (!text.Contains('%', StringComparison.Ordinal))
            return text;
        var bytes = Encoding.UTF8.GetBytes(text);
        var output = new List<byte>(bytes.Length);
        for (var i = 0; i < bytes.Length; i++)
        {
            if (bytes[i] == '%' && i + 2 < bytes.Length && IsHex(bytes[i + 1]) && IsHex(bytes[i + 2]))
            {
                output.Add((byte)(HexValue(bytes[i + 1]) * 16 + HexValue(bytes[i + 2])));
                i += 2;
            }
            else
                output.Add(bytes[i]);
        }
        return Encoding.UTF8.GetString(output.ToArray());
    }

    private static bool IsHex(byte b) => char.IsAsciiHexDigit((char)b);

    private static int HexValue(byte b) => b <= '9' ? b - '0' : (b | 0x20) - 'a' + 10;

    private static bool TryToAscii(string text, out string ascii)
    {
        ascii = string.Empty;
        var mapped = new StringBuilder(text.Length);
        foreach (var rune in text.EnumerateRunes())
        {
            if (!TryMap(rune, mapped))
                return false;
        }
        var labels = mapped.ToString().Split('.');
        var unicode = new string[labels.Length];
        for (var i = 0; i < labels.Length; i++)
        {
            var label = labels[i];
            unicode[i] = label;
            if (label.StartsWith("xn--", StringComparison.Ordinal))
            {
                if (!Punycode.TryDecode(label.AsSpan(4), out var decoded) || !IsMappedLabel(decoded))
                    return false;
                if (!string.Equals(Punycode.Encode(decoded), label[4..], StringComparison.Ordinal))
                    return false;
                unicode[i] = decoded;
            }
            else if (!Ascii.IsValid(label))
                labels[i] = $"xn--{Punycode.Encode(label)}";
            if (unicode[i].Length > 0 && Bidi(Rune.GetRuneAt(unicode[i], 0).Value) == BidiClass.Nsm)
                return false;
            if (MayChangeUnderNfc(unicode[i]))
                return false;
        }
        if (!SatisfiesBidiRule(unicode))
            return false;
        ascii = string.Join('.', labels);
        return true;
    }

    private static bool IsMappedLabel(string decoded)
    {
        if (decoded.Length == 0 || Ascii.IsValid(decoded))
            return false;
        var mapped = new StringBuilder(decoded.Length);
        foreach (var rune in decoded.EnumerateRunes())
        {
            if (!TryMap(rune, mapped))
                return false;
        }
        return string.Equals(mapped.ToString(), decoded, StringComparison.Ordinal);
    }

    private static bool TryMap(Rune rune, StringBuilder mapped)
    {
        var value = rune.Value;
        if (value < 0x80)
        {
            mapped.Append(char.ToLowerInvariant((char)value));
            return true;
        }
        switch (value)
        {
            case 0x00AD or 0x034F or 0x200B or 0x2060 or 0xFEFF or (>= 0x180B and <= 0x180D) or (>= 0xFE00 and <= 0xFE0F):
                return true;
            case 0x3002 or 0xFF61:
                mapped.Append('.');
                return true;
            case >= 0xFF01 and <= 0xFF5E:
                mapped.Append(char.ToLowerInvariant((char)(value - 0xFEE0)));
                return true;
            case 0x0130 or 0x017F:
                return false;
        }
        if (IdnaTable.IsInMappedBlock(value))
        {
            if (!IdnaTable.TryValid(value, out _))
                return false;
            mapped.Append(rune.ToString());
            return true;
        }
        if (!IdnaTable.IsKeptLetter(value))
            return false;
        mapped.Append(char.ConvertFromUtf32(IdnaTable.ToLower(value)));
        return true;
    }

    private static BidiClass Bidi(int point) =>
        point switch
        {
            >= 'a' and <= 'z' => BidiClass.L,
            >= '0' and <= '9' => BidiClass.En,
            '+' or '-' => BidiClass.Es,
            ',' or '.' or '/' or ':' => BidiClass.Cs,
            '#' or '$' or '%' => BidiClass.Et,
            < 0x80 => BidiClass.On,
            (>= 0x10D30 and <= 0x10D39) or (>= 0x10D40 and <= 0x10D49) => BidiClass.An,
            (>= 0x10800 and <= 0x10FFF) or (>= 0x1E800 and <= 0x1EFFF) => BidiClass.R,
            _ => IdnaTable.TryValid(point, out var bidi) ? bidi : BidiClass.L,
        };

    private static bool MayChangeUnderNfc(string label)
    {
        var previous = 0;
        foreach (var rune in label.EnumerateRunes())
        {
            var point = rune.Value;
            if (point >= 0x80 && Bidi(point) == BidiClass.Nsm && previous >= 0x80 && Bidi(previous) == BidiClass.Nsm)
                return true;
            if (point is >= 0x0653 and <= 0x0655 && previous is 0x0627 or 0x0648 or 0x064A or 0x06C1 or 0x06D2 or 0x06D5)
                return true;
            previous = point;
        }
        return false;
    }

    private static bool SatisfiesBidiRule(string[] labels)
    {
        var bidiDomain = false;
        foreach (var label in labels)
        {
            foreach (var rune in label.EnumerateRunes())
                bidiDomain |= Bidi(rune.Value) is BidiClass.R or BidiClass.Al or BidiClass.An;
        }
        if (!bidiDomain)
            return true;
        foreach (var label in labels)
        {
            if (label.Length > 0 && !SatisfiesBidiRule(label))
                return false;
        }
        return true;
    }

    private static bool SatisfiesBidiRule(string label)
    {
        var first = Bidi(Rune.GetRuneAt(label, 0).Value);
        if (first is not (BidiClass.L or BidiClass.R or BidiClass.Al))
            return false;
        var rightToLeft = first is not BidiClass.L;
        var last = first;
        var hasEn = false;
        var hasAn = false;
        foreach (var rune in label.EnumerateRunes())
        {
            var bidi = Bidi(rune.Value);
            var allowed = rightToLeft
                ? bidi is not BidiClass.L
                : bidi is not (BidiClass.R or BidiClass.Al or BidiClass.An);
            if (!allowed)
                return false;
            hasEn |= bidi == BidiClass.En;
            hasAn |= bidi == BidiClass.An;
            if (bidi != BidiClass.Nsm)
                last = bidi;
        }
        return rightToLeft
            ? last is BidiClass.R or BidiClass.Al or BidiClass.En or BidiClass.An && !(hasEn && hasAn)
            : last is BidiClass.L or BidiClass.En;
    }

    private static bool EndsInANumber(string host)
    {
        var labels = host.Split('.');
        var count = labels.Length;
        if (labels[^1].Length == 0)
        {
            if (count == 1)
                return false;
            count--;
        }
        var last = labels[count - 1];
        if (last.Length > 0 && IsAllDigits(last))
            return true;
        return TryParseIpv4Number(last, out _);
    }

    private static bool IsAllDigits(string text)
    {
        foreach (var c in text)
        {
            if (!char.IsAsciiDigit(c))
                return false;
        }
        return true;
    }

    private static bool TryParseIpv4(string host, out uint address)
    {
        address = 0;
        var parts = host.Split('.');
        var count = parts.Length;
        if (parts[^1].Length == 0 && count > 1)
            count--;
        if (count > 4)
            return false;
        var numbers = new ulong[count];
        for (var i = 0; i < count; i++)
        {
            if (!TryParseIpv4Number(parts[i], out numbers[i]))
                return false;
        }
        for (var i = 0; i < count - 1; i++)
        {
            if (numbers[i] > 255)
                return false;
        }
        if (numbers[count - 1] >= 1UL << (8 * (5 - count)))
            return false;
        var total = numbers[count - 1];
        for (var i = 0; i < count - 1; i++)
            total += numbers[i] << (8 * (3 - i));
        address = (uint)total;
        return true;
    }

    private static bool TryParseIpv4Number(string text, out ulong number)
    {
        number = 0;
        if (text.Length == 0)
            return false;
        var radix = 10;
        var digits = text.AsSpan();
        if (digits.Length >= 2 && digits[0] == '0' && digits[1] is 'x' or 'X')
        {
            radix = 16;
            digits = digits[2..];
        }
        else if (digits.Length >= 2 && digits[0] == '0')
        {
            radix = 8;
            digits = digits[1..];
        }
        foreach (var c in digits)
        {
            int value;
            if (char.IsAsciiDigit(c))
                value = c - '0';
            else if (radix == 16 && char.IsAsciiHexDigit(c))
                value = (c | 0x20) - 'a' + 10;
            else
                return false;
            if (value >= radix)
                return false;
            number = number * (ulong)radix + (ulong)value;
            if (number > uint.MaxValue)
                number = (ulong)uint.MaxValue + 1;
        }
        return true;
    }

    private static bool TryParseIpv6(ReadOnlySpan<char> input, out ushort[] address)
    {
        address = new ushort[8];
        var piece = 0;
        var compress = -1;
        var at = 0;
        char At(int i, ReadOnlySpan<char> text) => i < text.Length ? text[i] : '\0';
        bool End(int i, ReadOnlySpan<char> text) => i >= text.Length;
        if (At(at, input) == ':')
        {
            if (At(at + 1, input) != ':')
                return false;
            at += 2;
            piece++;
            compress = piece;
        }
        while (!End(at, input))
        {
            if (piece == 8)
                return false;
            if (input[at] == ':')
            {
                if (compress != -1)
                    return false;
                at++;
                piece++;
                compress = piece;
                continue;
            }
            var value = 0;
            var length = 0;
            while (length < 4 && !End(at, input) && char.IsAsciiHexDigit(input[at]))
            {
                value = value * 16 + (input[at] <= '9' ? input[at] - '0' : (input[at] | 0x20) - 'a' + 10);
                at++;
                length++;
            }
            if (!End(at, input) && input[at] == '.')
            {
                if (length == 0)
                    return false;
                at -= length;
                if (piece > 6)
                    return false;
                var seen = 0;
                while (!End(at, input))
                {
                    var part = -1;
                    if (seen > 0)
                    {
                        if (input[at] == '.' && seen < 4)
                            at++;
                        else
                            return false;
                    }
                    if (End(at, input) || !char.IsAsciiDigit(input[at]))
                        return false;
                    while (!End(at, input) && char.IsAsciiDigit(input[at]))
                    {
                        var digit = input[at] - '0';
                        if (part == -1)
                            part = digit;
                        else if (part == 0)
                            return false;
                        else
                            part = part * 10 + digit;
                        if (part > 255)
                            return false;
                        at++;
                    }
                    address[piece] = (ushort)(address[piece] * 0x100 + part);
                    seen++;
                    if (seen is 2 or 4)
                        piece++;
                }
                if (seen != 4)
                    return false;
                break;
            }
            if (!End(at, input) && input[at] == ':')
            {
                at++;
                if (End(at, input))
                    return false;
            }
            else if (!End(at, input))
                return false;
            address[piece] = (ushort)value;
            piece++;
        }
        if (compress != -1)
        {
            var swaps = piece - compress;
            piece = 7;
            while (piece != 0 && swaps > 0)
            {
                (address[piece], address[compress + swaps - 1]) = (address[compress + swaps - 1], address[piece]);
                piece--;
                swaps--;
            }
        }
        else if (piece != 8)
            return false;
        return true;
    }

    private static string SerializeIpv6(ushort[] address)
    {
        var bestStart = -1;
        var bestLength = 1;
        for (var i = 0; i < 8; )
        {
            if (address[i] != 0)
            {
                i++;
                continue;
            }
            var start = i;
            while (i < 8 && address[i] == 0)
                i++;
            if (i - start > bestLength)
            {
                bestStart = start;
                bestLength = i - start;
            }
        }
        var builder = new StringBuilder(39);
        var ignore = false;
        for (var i = 0; i < 8; i++)
        {
            if (ignore && address[i] == 0)
                continue;
            ignore = false;
            if (i == bestStart)
            {
                builder.Append(i == 0 ? "::" : ":");
                ignore = true;
                continue;
            }
            builder.Append(address[i].ToString("x", CultureInfo.InvariantCulture));
            if (i != 7)
                builder.Append(':');
        }
        return builder.ToString();
    }
}
