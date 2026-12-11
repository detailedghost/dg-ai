using System.Text;

namespace Dg.Core.Json;

internal static class JsEscape
{
    private const string Hex = "0123456789abcdef";

    public static int Write(ReadOnlySpan<char> text, Span<byte> destination)
    {
        var length = 0;
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            switch (c)
            {
                case '"':
                    destination[length++] = (byte)'\\';
                    destination[length++] = (byte)'"';
                    break;
                case '\\':
                    destination[length++] = (byte)'\\';
                    destination[length++] = (byte)'\\';
                    break;
                case '\b' or '\t' or '\n' or '\f' or '\r':
                    destination[length++] = (byte)'\\';
                    destination[length++] = (byte)Short(c);
                    break;
                case < ' ':
                    length = Unit(destination, length, c);
                    break;
                case < '\u0080':
                    destination[length++] = (byte)c;
                    break;
                default:
                    if (char.IsHighSurrogate(c) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
                    {
                        length += new Rune(c, text[i + 1]).EncodeToUtf8(destination[length..]);
                        i++;
                    }
                    else if (char.IsSurrogate(c))
                        length = Unit(destination, length, c);
                    else
                        length += new Rune(c).EncodeToUtf8(destination[length..]);
                    break;
            }
        }
        return length;
    }

    public static string Text(string text)
    {
        var buffer = new byte[text.Length * 6 + 2];
        var written = Write(text, buffer);
        return Encoding.UTF8.GetString(buffer, 0, written);
    }

    private static char Short(char c) =>
        c switch
        {
            '\b' => 'b',
            '\t' => 't',
            '\n' => 'n',
            '\f' => 'f',
            _ => 'r',
        };

    private static int Unit(Span<byte> destination, int length, char c)
    {
        destination[length++] = (byte)'\\';
        destination[length++] = (byte)'u';
        destination[length++] = (byte)Hex[(c >> 12) & 0xf];
        destination[length++] = (byte)Hex[(c >> 8) & 0xf];
        destination[length++] = (byte)Hex[(c >> 4) & 0xf];
        destination[length++] = (byte)Hex[c & 0xf];
        return length;
    }
}
