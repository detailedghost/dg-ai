using System.Buffers;

namespace Dg.Core.Json;

public struct JsJsonWriter
{
    private const int Chunk = 256;
    private const int WorstBytesPerChar = 6;

    private readonly IBufferWriter<byte> _sink;
    private readonly int _indent;
    private byte[] _hasItems;
    private int _depth;
    private bool _afterName;

    public JsJsonWriter(IBufferWriter<byte> sink, int indent = 0)
    {
        ArgumentNullException.ThrowIfNull(sink);
        _sink = sink;
        _indent = indent;
        _hasItems = new byte[8];
        _depth = 0;
        _afterName = false;
    }

    public void BeginObject() => Begin('{');

    public void EndObject() => End('}');

    public void BeginArray() => Begin('[');

    public void EndArray() => End(']');

    public void PropertyName(string name)
    {
        Separate();
        WriteQuoted(name);
        Raw(':');
        if (_indent > 0)
            Raw(' ');
        _afterName = true;
    }

    public void String(string text)
    {
        BeforeValue();
        WriteQuoted(text);
    }

    public void Number(double value)
    {
        BeforeValue();
        if (double.IsFinite(value))
        {
            Span<char> text = stackalloc char[JsNumber.MaxLength];
            var length = JsNumber.Format(value, text);
            var span = _sink.GetSpan(length);
            for (var i = 0; i < length; i++)
                span[i] = (byte)text[i];
            _sink.Advance(length);
        }
        else
            Ascii("null");
    }

    public void Bool(bool value)
    {
        BeforeValue();
        Ascii(value ? "true" : "false");
    }

    public void Null()
    {
        BeforeValue();
        Ascii("null");
    }

    public void Value(JsValue value)
    {
        ArgumentNullException.ThrowIfNull(value);
        var stack = new List<(JsValue Node, int Next)>();
        Open(value, stack);
        while (stack.Count > 0)
        {
            var (node, next) = stack[^1];
            if (node.Kind == JsKind.Array)
            {
                if (next >= node.Items.Count)
                {
                    EndArray();
                    stack.RemoveAt(stack.Count - 1);
                    continue;
                }
                stack[^1] = (node, next + 1);
                Open(node.Items[next], stack);
            }
            else
            {
                if (next >= node.Properties.Count)
                {
                    EndObject();
                    stack.RemoveAt(stack.Count - 1);
                    continue;
                }
                stack[^1] = (node, next + 1);
                var property = node.Properties[next];
                PropertyName(property.Key);
                Open(property.Value, stack);
            }
        }
    }

    private void Open(JsValue value, List<(JsValue Node, int Next)> stack)
    {
        switch (value.Kind)
        {
            case JsKind.Null:
                Null();
                break;
            case JsKind.Boolean:
                Bool(value.AsBoolean());
                break;
            case JsKind.Number:
                Number(value.AsNumber());
                break;
            case JsKind.String:
                String(value.AsString());
                break;
            case JsKind.Array:
                BeginArray();
                stack.Add((value, 0));
                break;
            default:
                BeginObject();
                stack.Add((value, 0));
                break;
        }
    }

    private void Begin(char open)
    {
        BeforeValue();
        Raw(open);
        if (_depth == _hasItems.Length)
            Array.Resize(ref _hasItems, _depth * 2);
        _hasItems[_depth++] = 0;
    }

    private void End(char close)
    {
        var had = _hasItems[--_depth] != 0;
        if (had && _indent > 0)
            Newline(_depth);
        Raw(close);
    }

    private void BeforeValue()
    {
        if (_afterName)
            _afterName = false;
        else if (_depth > 0)
            Separate();
    }

    private void Separate()
    {
        if (_hasItems[_depth - 1] != 0)
            Raw(',');
        _hasItems[_depth - 1] = 1;
        if (_indent > 0)
            Newline(_depth);
    }

    private void Newline(int level)
    {
        var width = level * _indent;
        var span = _sink.GetSpan(width + 1);
        span[0] = (byte)'\n';
        span.Slice(1, width).Fill((byte)' ');
        _sink.Advance(width + 1);
    }

    private void Raw(char c)
    {
        var span = _sink.GetSpan(1);
        span[0] = (byte)c;
        _sink.Advance(1);
    }

    private void Ascii(string text)
    {
        var span = _sink.GetSpan(text.Length);
        for (var i = 0; i < text.Length; i++)
            span[i] = (byte)text[i];
        _sink.Advance(text.Length);
    }

    private void WriteQuoted(string text)
    {
        Raw('"');
        var at = 0;
        while (at < text.Length)
        {
            var end = Math.Min(at + Chunk, text.Length);
            if (end < text.Length && char.IsHighSurrogate(text[end - 1]) && char.IsLowSurrogate(text[end]))
                end++;
            var span = _sink.GetSpan((end - at) * WorstBytesPerChar);
            var written = JsEscape.Write(text.AsSpan(at, end - at), span);
            _sink.Advance(written);
            at = end;
        }
        Raw('"');
    }
}
