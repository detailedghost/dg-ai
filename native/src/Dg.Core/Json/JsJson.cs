using System.Buffers;
using System.Text;

namespace Dg.Core.Json;

public static class JsJson
{
    public static bool TryParse(ReadOnlySpan<byte> utf8, out JsValue? value) =>
        JsParser.TryParse(Encoding.UTF8.GetString(utf8), out value);

    public static JsValue Parse(ReadOnlySpan<byte> utf8) =>
        TryParse(utf8, out var value) ? value! : throw new FormatException("the text is not valid JSON");

    public static byte[] Stringify(JsValue value, int indent = 0)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer, indent);
        writer.Value(value);
        return buffer.WrittenSpan.ToArray();
    }

    public static int ByteCount(JsValue value, int indent = 0)
    {
        var sink = new CountingSink();
        var writer = new JsJsonWriter(sink, indent);
        writer.Value(value);
        return sink.Count;
    }

    internal static bool TryParseText(ReadOnlySpan<char> text, out JsValue? value) => JsParser.TryParse(text, out value);

    private sealed class CountingSink : IBufferWriter<byte>
    {
        private byte[] _scratch = new byte[4096];

        public int Count { get; private set; }

        public void Advance(int count) => Count += count;

        public Memory<byte> GetMemory(int sizeHint = 0) => Scratch(sizeHint);

        public Span<byte> GetSpan(int sizeHint = 0) => Scratch(sizeHint);

        private byte[] Scratch(int sizeHint)
        {
            if (sizeHint > _scratch.Length)
                _scratch = new byte[sizeHint];
            return _scratch;
        }
    }
}
