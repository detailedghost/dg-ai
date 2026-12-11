using System.Globalization;
using System.Text;

namespace Dg.Core.Json;

internal ref struct JsParser
{
    public const int MaxDepth = 4096;

    private readonly ReadOnlySpan<char> _text;
    private int _at;

    private JsParser(ReadOnlySpan<char> text)
    {
        _text = text;
        _at = 0;
    }

    public static bool TryParse(ReadOnlySpan<char> text, out JsValue? value)
    {
        var parser = new JsParser(text);
        parser.SkipWhiteSpace();
        if (parser.TryDocument(out value))
        {
            parser.SkipWhiteSpace();
            if (parser._at == text.Length)
                return true;
        }
        value = null;
        return false;
    }

    private void SkipWhiteSpace()
    {
        while (_at < _text.Length && _text[_at] is ' ' or '\t' or '\n' or '\r')
            _at++;
    }

    private bool TryDocument(out JsValue? result)
    {
        result = null;
        var frames = new Frame[16];
        var count = 0;
        while (true)
        {
            if (!TryBeginValue(count, out var value, out var opening))
                return false;
            if (opening is { } isObject)
            {
                if (count == frames.Length)
                    Array.Resize(ref frames, count * 2);
                frames[count++] = isObject ? Frame.ForObject() : Frame.ForArray();
                if (isObject && !TryKey(out frames[count - 1].Key))
                    return false;
                continue;
            }
            var needsValue = false;
            while (!needsValue)
            {
                if (count == 0)
                {
                    result = value;
                    return true;
                }
                ref var frame = ref frames[count - 1];
                if (frame.Properties is { } properties)
                    properties.Set(frame.Key!, value!);
                else
                    frame.Items!.Add(value!);
                SkipWhiteSpace();
                if (_at >= _text.Length)
                    return false;
                var next = _text[_at++];
                if (next == ',')
                {
                    SkipWhiteSpace();
                    if (frame.Properties is not null && !TryKey(out frame.Key))
                        return false;
                    needsValue = true;
                }
                else if (frame.Properties is { } closing && next == '}')
                {
                    value = JsValue.FromProperties(closing.Build());
                    frames[--count] = default;
                }
                else if (frame.Items is { } items && next == ']')
                {
                    value = JsValue.FromItems(items.ToArray());
                    frames[--count] = default;
                }
                else
                    return false;
            }
        }
    }

    private bool TryBeginValue(int depth, out JsValue? value, out bool? opening)
    {
        value = null;
        opening = null;
        if (_at >= _text.Length)
            return false;
        switch (_text[_at])
        {
            case '{':
                return TryOpen(depth, '}', out value, out opening, isObject: true);
            case '[':
                return TryOpen(depth, ']', out value, out opening, isObject: false);
            case '"':
                if (!TryString(out var text))
                    return false;
                value = JsValue.FromString(text!);
                return true;
            case 't':
                value = JsValue.True;
                return TryLiteral("true");
            case 'f':
                value = JsValue.False;
                return TryLiteral("false");
            case 'n':
                value = JsValue.Null;
                return TryLiteral("null");
            default:
                return TryNumber(out value);
        }
    }

    private bool TryOpen(int depth, char close, out JsValue? value, out bool? opening, bool isObject)
    {
        value = null;
        opening = null;
        if (depth >= MaxDepth)
            return false;
        _at++;
        SkipWhiteSpace();
        if (_at < _text.Length && _text[_at] == close)
        {
            _at++;
            value = isObject ? JsValue.FromProperties([]) : JsValue.FromItems([]);
            return true;
        }
        opening = isObject;
        return true;
    }

    private bool TryKey(out string? key)
    {
        key = null;
        if (_at >= _text.Length || _text[_at] != '"' || !TryString(out key))
            return false;
        SkipWhiteSpace();
        if (_at >= _text.Length || _text[_at++] != ':')
            return false;
        SkipWhiteSpace();
        return true;
    }

    private bool TryLiteral(string word)
    {
        if (!_text[_at..].StartsWith(word, StringComparison.Ordinal))
            return false;
        _at += word.Length;
        return true;
    }

    private struct Frame
    {
        public List<JsValue>? Items;
        public JsObjectBuilder? Properties;
        public string? Key;

        public static Frame ForArray() => new() { Items = [] };

        public static Frame ForObject() => new() { Properties = new JsObjectBuilder() };
    }

    private bool TryString(out string? text)
    {
        text = null;
        _at++;
        var start = _at;
        while (_at < _text.Length)
        {
            var c = _text[_at];
            if (c == '"')
            {
                text = _text[start.._at].ToString();
                _at++;
                return true;
            }
            if (c < ' ')
                return false;
            if (c == '\\')
                return TryEscapedString(start, out text);
            _at++;
        }
        return false;
    }

    private bool TryEscapedString(int start, out string? text)
    {
        text = null;
        var builder = new StringBuilder();
        builder.Append(_text[start.._at]);
        while (_at < _text.Length)
        {
            var c = _text[_at++];
            if (c == '"')
            {
                text = builder.ToString();
                return true;
            }
            if (c < ' ')
                return false;
            if (c != '\\')
            {
                builder.Append(c);
                continue;
            }
            if (_at >= _text.Length)
                return false;
            var escape = _text[_at++];
            switch (escape)
            {
                case '"' or '\\' or '/':
                    builder.Append(escape);
                    break;
                case 'b':
                    builder.Append('\b');
                    break;
                case 'f':
                    builder.Append('\f');
                    break;
                case 'n':
                    builder.Append('\n');
                    break;
                case 'r':
                    builder.Append('\r');
                    break;
                case 't':
                    builder.Append('\t');
                    break;
                case 'u':
                    if (_at + 4 > _text.Length || !TryHex4(_text.Slice(_at, 4), out var unit))
                        return false;
                    builder.Append(unit);
                    _at += 4;
                    break;
                default:
                    return false;
            }
        }
        return false;
    }

    private static bool TryHex4(ReadOnlySpan<char> digits, out char unit)
    {
        var number = 0;
        foreach (var digit in digits)
        {
            var part = digit switch
            {
                >= '0' and <= '9' => digit - '0',
                >= 'a' and <= 'f' => digit - 'a' + 10,
                >= 'A' and <= 'F' => digit - 'A' + 10,
                _ => -1,
            };
            if (part < 0)
            {
                unit = '\0';
                return false;
            }
            number = (number << 4) | part;
        }
        unit = (char)number;
        return true;
    }

    private bool TryNumber(out JsValue? value)
    {
        value = null;
        var start = _at;
        if (_at < _text.Length && _text[_at] == '-')
            _at++;
        if (_at >= _text.Length)
            return false;
        if (_text[_at] == '0')
            _at++;
        else if (_text[_at] is >= '1' and <= '9')
            SkipDigits();
        else
            return false;
        if (_at < _text.Length && _text[_at] == '.')
        {
            _at++;
            if (!SkipDigits())
                return false;
        }
        if (_at < _text.Length && _text[_at] is 'e' or 'E')
        {
            _at++;
            if (_at < _text.Length && _text[_at] is '+' or '-')
                _at++;
            if (!SkipDigits())
                return false;
        }
        value = JsValue.FromNumber(
            double.Parse(_text[start.._at], NumberStyles.Float, CultureInfo.InvariantCulture)
        );
        return true;
    }

    private bool SkipDigits()
    {
        var start = _at;
        while (_at < _text.Length && _text[_at] is >= '0' and <= '9')
            _at++;
        return _at > start;
    }
}
