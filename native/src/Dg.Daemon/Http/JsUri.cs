using System.Text;

namespace Dg.Daemon.Http;

/// <summary>decodeURIComponent and encodeURIComponent with the JavaScript rules.</summary>
public static class JsUri
{
    private static readonly UTF8Encoding Strict = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    /// <summary>Returns null where decodeURIComponent throws a URIError.</summary>
    public static string? DecodeComponent(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        if (!text.Contains('%', StringComparison.Ordinal))
            return text;
        var output = new StringBuilder(text.Length);
        var run = new List<byte>();
        var i = 0;
        while (i < text.Length)
        {
            if (text[i] != '%')
            {
                output.Append(text[i++]);
                continue;
            }
            run.Clear();
            while (i < text.Length && text[i] == '%')
            {
                if (i + 2 >= text.Length || !IsHex(text[i + 1]) || !IsHex(text[i + 2]))
                    return null;
                run.Add((byte)((HexValue(text[i + 1]) << 4) | HexValue(text[i + 2])));
                i += 3;
            }
            try
            {
                output.Append(Strict.GetString([.. run]));
            }
            catch (DecoderFallbackException)
            {
                return null;
            }
        }
        return output.ToString();
    }

    /// <summary>encodeURIComponent, then <c>'()*</c> as escapes too, as the RFC 5987 value needs.</summary>
    public static string EncodeExtendedValue(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        var bytes = Encoding.UTF8.GetBytes(text);
        var output = new StringBuilder(bytes.Length * 3);
        foreach (var value in bytes)
        {
            if (IsUnreserved(value))
                output.Append((char)value);
            else
                output.Append('%').Append(Convert.ToHexString([value]));
        }
        return output.ToString();
    }

    private static bool IsUnreserved(byte value) =>
        value is (>= (byte)'A' and <= (byte)'Z') or (>= (byte)'a' and <= (byte)'z') or (>= (byte)'0' and <= (byte)'9')
            or (byte)'-' or (byte)'_' or (byte)'.' or (byte)'!' or (byte)'~';

    private static bool IsHex(char c) => char.IsAsciiHexDigit(c);

    private static int HexValue(char c) => c <= '9' ? c - '0' : (c | 0x20) - 'a' + 10;
}
