using System.Text;
using Dg.Core.Json;

namespace Dg.Core.Redact;

public static class CredentialScrub
{
    private const int MinFormLength = 4;
    private const string UpperHex = "0123456789ABCDEF";

    public static string[] SecretForms(IReadOnlyList<string> values)
    {
        ArgumentNullException.ThrowIfNull(values);
        var seen = new HashSet<string>(StringComparer.Ordinal);
        var forms = new List<(string Form, int Index)>();
        foreach (var value in values)
        {
            foreach (var form in FormsOf(value))
            {
                if (form.Length >= MinFormLength && seen.Add(form))
                    forms.Add((form, forms.Count));
            }
        }
        forms.Sort(static (a, b) => a.Form.Length != b.Form.Length ? b.Form.Length.CompareTo(a.Form.Length) : a.Index.CompareTo(b.Index));
        var sorted = new string[forms.Count];
        for (var i = 0; i < sorted.Length; i++)
            sorted[i] = forms[i].Form;
        return sorted;
    }

    public static string ScrubText(string text, IReadOnlyList<string> values)
    {
        ArgumentNullException.ThrowIfNull(text);
        return RedactBefore(text, SecretForms(values), text.Length, 0).Output;
    }

    internal static (string Output, int Carried) RedactBefore(string text, string[] forms, int cut, int carried)
    {
        var output = new StringBuilder(text.Length);
        var position = 0;
        foreach (var (from, to) in CoveredSpans(text, forms, carried))
        {
            if (from >= cut)
                break;
            if (from > position)
                output.Append(text, position, from - position);
            if (!(carried > 0 && from == 0))
                output.Append(Redaction.Redacted);
            position = to;
        }
        var end = Math.Min(Math.Max(position, cut), text.Length);
        if (end > position)
            output.Append(text, position, end - position);
        return (output.ToString(), Math.Max(0, Math.Max(position, carried) - cut));
    }

    private static List<(int From, int To)> CoveredSpans(string text, string[] forms, int carried)
    {
        var spans = new List<(int From, int To)>();
        if (carried > 0)
            spans.Add((0, carried));
        foreach (var form in forms)
        {
            for (var at = text.IndexOf(form, StringComparison.Ordinal); at != -1; at = text.IndexOf(form, at + 1, StringComparison.Ordinal))
                spans.Add((at, at + form.Length));
        }
        spans.Sort(static (a, b) => a.From != b.From ? a.From.CompareTo(b.From) : b.To.CompareTo(a.To));
        var merged = new List<(int From, int To)>(spans.Count);
        foreach (var (from, to) in spans)
        {
            if (merged.Count > 0 && from < merged[^1].To)
                merged[^1] = (merged[^1].From, Math.Max(merged[^1].To, to));
            else
                merged.Add((from, to));
        }
        return merged;
    }

    private static string[] FormsOf(string value)
    {
        var bytes = Encoding.UTF8.GetBytes(value);
        var base64 = Convert.ToBase64String(bytes);
        var base64Url = base64.TrimEnd('=').Replace('+', '-').Replace('/', '_');
        var encoded = PercentEncode(bytes, form: false);
        var form = PercentEncode(bytes, form: true);
        return
        [
            value,
            JsEscape.Text(value),
            base64,
            base64.TrimEnd('='),
            base64Url,
            base64Url,
            encoded,
            LowerHex(encoded),
            form,
            LowerHex(form),
        ];
    }

    private static string PercentEncode(byte[] bytes, bool form)
    {
        var builder = new StringBuilder(bytes.Length * 3);
        foreach (var b in bytes)
        {
            if (form ? IsFormSafe(b) : IsComponentSafe(b))
                builder.Append((char)b);
            else if (form && b == (byte)' ')
                builder.Append('+');
            else
                builder.Append('%').Append(UpperHex[b >> 4]).Append(UpperHex[b & 0xF]);
        }
        return builder.ToString();
    }

    private static bool IsAlphanumeric(byte b) => b is (>= (byte)'a' and <= (byte)'z') or (>= (byte)'A' and <= (byte)'Z') or (>= (byte)'0' and <= (byte)'9');

    private static bool IsComponentSafe(byte b) =>
        IsAlphanumeric(b) || b is (byte)'-' or (byte)'_' or (byte)'.' or (byte)'!' or (byte)'~' or (byte)'*' or (byte)'\'' or (byte)'(' or (byte)')';

    private static bool IsFormSafe(byte b) => IsAlphanumeric(b) || b is (byte)'*' or (byte)'-' or (byte)'.' or (byte)'_';

    private static string LowerHex(string text)
    {
        var chars = text.ToCharArray();
        for (var i = 0; i + 2 < chars.Length; i++)
        {
            if (chars[i] == '%' && IsUpperHexDigit(chars[i + 1]) && IsUpperHexDigit(chars[i + 2]))
            {
                chars[i + 1] = char.ToLowerInvariant(chars[i + 1]);
                chars[i + 2] = char.ToLowerInvariant(chars[i + 2]);
                i += 2;
            }
        }
        return new string(chars);
    }

    private static bool IsUpperHexDigit(char c) => c is (>= '0' and <= '9') or (>= 'A' and <= 'F');
}

/// <summary>Scrubs a chunked stream, holding back only a tail that could start a secret form.</summary>
public sealed class StreamScrubber(IReadOnlyList<string> values)
{
    private readonly string[] _forms = CredentialScrub.SecretForms(values);
    private string _buffer = "";
    private int _carried;

    public string Push(string chunk)
    {
        ArgumentNullException.ThrowIfNull(chunk);
        if (_forms.Length == 0)
            return chunk;
        _buffer += chunk;
        var hold = _forms[0].Length - 1;
        var keep = 0;
        for (var size = Math.Min(hold, _buffer.Length); size > 0; size--)
        {
            if (CouldStart(_buffer.AsSpan(_buffer.Length - size), size))
            {
                keep = size;
                break;
            }
        }
        var cut = _buffer.Length - keep;
        var (output, carried) = CredentialScrub.RedactBefore(_buffer, _forms, cut, _carried);
        _buffer = _buffer[cut..];
        _carried = carried;
        return output;
    }

    public string Flush()
    {
        var rest = _forms.Length == 0 ? "" : CredentialScrub.RedactBefore(_buffer, _forms, _buffer.Length, _carried).Output;
        _buffer = "";
        _carried = 0;
        return rest;
    }

    private bool CouldStart(ReadOnlySpan<char> tail, int size)
    {
        foreach (var form in _forms)
        {
            if (form.Length > size && form.AsSpan().StartsWith(tail, StringComparison.Ordinal))
                return true;
        }
        return false;
    }
}
