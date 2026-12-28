namespace Dg.Daemon.DgDb;

/// <summary>Base64 without padding, as strict as the age format: only the 64 characters, no '=', and zero bits in the last character.</summary>
internal static class AgeBase64
{
    public static bool IsValidLength(int characters) => characters % 4 != 1;

    public static int DecodedLength(int characters) => characters * 6 / 8;

    public static bool TryDecode(ReadOnlySpan<byte> text, Span<byte> output)
    {
        if (!IsValidLength(text.Length) || output.Length != DecodedLength(text.Length))
            return false;
        var accumulator = 0;
        var bits = 0;
        var index = 0;
        foreach (var c in text)
        {
            var value = ValueOf(c);
            if (value < 0)
                return false;
            accumulator = ((accumulator << 6) | value) & 0xffff;
            bits += 6;
            if (bits < 8)
                continue;
            bits -= 8;
            output[index++] = (byte)(accumulator >> bits);
        }
        return (accumulator & ((1 << bits) - 1)) == 0;
    }

    private static int ValueOf(byte c) =>
        c switch
        {
            >= (byte)'A' and <= (byte)'Z' => c - 'A',
            >= (byte)'a' and <= (byte)'z' => c - 'a' + 26,
            >= (byte)'0' and <= (byte)'9' => c - '0' + 52,
            (byte)'+' => 62,
            (byte)'/' => 63,
            _ => -1,
        };
}
