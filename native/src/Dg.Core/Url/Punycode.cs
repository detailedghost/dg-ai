using System.Text;

namespace Dg.Core.Url;

internal static class Punycode
{
    private const int Base = 36;
    private const int TMin = 1;
    private const int TMax = 26;
    private const int Skew = 38;
    private const int Damp = 700;
    private const int InitialBias = 72;
    private const int InitialN = 128;

    public static string Encode(string label)
    {
        var points = new List<int>(label.Length);
        foreach (var rune in label.EnumerateRunes())
            points.Add(rune.Value);
        var output = new StringBuilder(label.Length + 8);
        foreach (var point in points)
        {
            if (point < 0x80)
                output.Append((char)point);
        }
        var basic = output.Length;
        var handled = basic;
        if (basic > 0)
            output.Append('-');
        var n = InitialN;
        var delta = 0L;
        var bias = InitialBias;
        while (handled < points.Count)
        {
            var next = int.MaxValue;
            foreach (var point in points)
            {
                if (point >= n && point < next)
                    next = point;
            }
            delta += (long)(next - n) * (handled + 1);
            n = next;
            foreach (var point in points)
            {
                if (point < n)
                    delta++;
                if (point != n)
                    continue;
                var q = delta;
                for (var k = Base; ; k += Base)
                {
                    var t = Threshold(k, bias);
                    if (q < t)
                        break;
                    output.Append(Digit((int)(t + (q - t) % (Base - t))));
                    q = (q - t) / (Base - t);
                }
                output.Append(Digit((int)q));
                bias = Adapt(delta, handled + 1, handled == basic);
                delta = 0;
                handled++;
            }
            delta++;
            n++;
        }
        return output.ToString();
    }

    public static bool TryDecode(ReadOnlySpan<char> input, out string decoded)
    {
        decoded = string.Empty;
        var output = new List<int>();
        var split = input.LastIndexOf('-');
        var start = 0;
        if (split > 0)
        {
            foreach (var c in input[..split])
            {
                if (c >= 0x80)
                    return false;
                output.Add(c);
            }
            start = split + 1;
        }
        var n = InitialN;
        var i = 0L;
        var bias = InitialBias;
        var at = start;
        while (at < input.Length)
        {
            var old = i;
            var w = 1L;
            for (var k = Base; ; k += Base)
            {
                if (at >= input.Length)
                    return false;
                var digit = DigitValue(input[at++]);
                if (digit < 0)
                    return false;
                i += digit * w;
                if (i > int.MaxValue)
                    return false;
                var t = Threshold(k, bias);
                if (digit < t)
                    break;
                w *= Base - t;
                if (w > int.MaxValue)
                    return false;
            }
            bias = Adapt(i - old, output.Count + 1, old == 0);
            var next = n + i / (output.Count + 1);
            if (!IsScalar(next))
                return false;
            n = (int)next;
            i %= output.Count + 1;
            output.Insert((int)i, n);
            i++;
        }
        var builder = new StringBuilder(output.Count);
        foreach (var point in output)
        {
            if (!IsScalar(point))
                return false;
            builder.Append(char.ConvertFromUtf32(point));
        }
        decoded = builder.ToString();
        return true;
    }

    private static bool IsScalar(long point) => point is >= 0 and <= 0x10FFFF and not (>= 0xD800 and <= 0xDFFF);

    private static int Threshold(int k, int bias) => k <= bias ? TMin : k >= bias + TMax ? TMax : k - bias;

    private static char Digit(int value) => (char)(value < 26 ? 'a' + value : '0' + value - 26);

    private static int DigitValue(char c) =>
        c switch
        {
            >= 'a' and <= 'z' => c - 'a',
            >= 'A' and <= 'Z' => c - 'A',
            >= '0' and <= '9' => c - '0' + 26,
            _ => -1,
        };

    private static int Adapt(long delta, int points, bool first)
    {
        delta = first ? delta / Damp : delta / 2;
        delta += delta / points;
        var k = 0;
        while (delta > (Base - TMin) * TMax / 2)
        {
            delta /= Base - TMin;
            k += Base;
        }
        return (int)(k + (Base - TMin + 1) * delta / (delta + Skew));
    }
}
