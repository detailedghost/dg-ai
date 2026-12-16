using System.Globalization;

namespace Dg.Core.Json;

internal static class JsNumber
{
    public const int MaxLength = 32;

    public static int Format(double value, Span<char> destination)
    {
        if (value == 0)
        {
            destination[0] = '0';
            return 1;
        }
        var length = 0;
        if (value < 0)
        {
            destination[length++] = '-';
            value = -value;
        }
        Span<char> raw = stackalloc char[MaxLength];
        value.TryFormat(raw, out var rawLength, "R", CultureInfo.InvariantCulture);
        Span<char> digits = stackalloc char[MaxLength];
        var digitCount = 0;
        var pointAt = -1;
        var exponent = 0;
        for (var i = 0; i < rawLength; i++)
        {
            var c = raw[i];
            if (c == '.')
                pointAt = digitCount;
            else if (c is 'E' or 'e')
            {
                exponent = int.Parse(raw[(i + 1)..rawLength], NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture);
                break;
            }
            else
                digits[digitCount++] = c;
        }
        if (pointAt < 0)
            pointAt = digitCount;
        var lead = 0;
        while (lead < digitCount - 1 && digits[lead] == '0')
            lead++;
        var end = digitCount;
        while (end > lead + 1 && digits[end - 1] == '0')
            end--;
        var significant = digits[lead..end];
        var k = significant.Length;
        var n = pointAt - lead + exponent;
        if (k <= n && n <= 21)
        {
            significant.CopyTo(destination[length..]);
            length += k;
            destination.Slice(length, n - k).Fill('0');
            return length + n - k;
        }
        if (0 < n && n <= 21)
        {
            significant[..n].CopyTo(destination[length..]);
            length += n;
            destination[length++] = '.';
            significant[n..].CopyTo(destination[length..]);
            return length + k - n;
        }
        if (-6 < n && n <= 0)
        {
            destination[length++] = '0';
            destination[length++] = '.';
            destination.Slice(length, -n).Fill('0');
            length += -n;
            significant.CopyTo(destination[length..]);
            return length + k;
        }
        destination[length++] = significant[0];
        if (k > 1)
        {
            destination[length++] = '.';
            significant[1..].CopyTo(destination[length..]);
            length += k - 1;
        }
        destination[length++] = 'e';
        var power = n - 1;
        destination[length++] = power < 0 ? '-' : '+';
        Math.Abs(power).TryFormat(destination[length..], out var written, default, CultureInfo.InvariantCulture);
        return length + written;
    }
}
