using System.Buffers;
using System.Globalization;
using System.Text;
using System.Text.Json;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

/// <summary>The <c>JSON.stringify(JSON.parse(raw))</c> byte count of valid JSON, read without a tree.</summary>
internal static class PwExtStringify
{
    public static int ByteCount(ReadOnlySpan<byte> raw)
    {
        var sink = new CountingSink();
        var writer = new JsJsonWriter(sink);
        var reader = PwExtJson.Reader(raw);
        var frames = new List<Frame>();
        var keys = new KeyTable();
        var result = 0;
        while (reader.Read())
        {
            int bytes;
            switch (reader.TokenType)
            {
                case JsonTokenType.StartObject or JsonTokenType.StartArray:
                    frames.Add(new Frame(reader.TokenType == JsonTokenType.StartObject, keys.Count));
                    continue;
                case JsonTokenType.PropertyName:
                    var key = Body(reader);
                    var frame = frames[^1];
                    var found = keys.Find(raw, frames.Count, frame.KeysStart, frame.Count, key);
                    if (found < 0)
                    {
                        found = keys.Add(raw, frames.Count, frame.KeysStart, frame.Count, key);
                        frame = frame with { Total = frame.Total + (frame.Count > 0 ? 1 : 0) + StringBytes(raw, key) + 1, Count = frame.Count + 1 };
                    }
                    frames[^1] = frame with { Pending = found };
                    continue;
                case JsonTokenType.EndObject or JsonTokenType.EndArray:
                    var closed = frames[^1];
                    frames.RemoveAt(frames.Count - 1);
                    if (closed.IsObject)
                        keys.Close(frames.Count + 1, closed.KeysStart);
                    bytes = closed.Total;
                    break;
                case JsonTokenType.String:
                    bytes = StringBytes(raw, Body(reader));
                    break;
                default:
                    var before = sink.Count;
                    if (reader.TokenType == JsonTokenType.Number)
                        writer.Number(double.Parse(reader.ValueSpan, NumberStyles.Float, CultureInfo.InvariantCulture));
                    else if (reader.TokenType == JsonTokenType.Null)
                        writer.Null();
                    else
                        writer.Bool(reader.TokenType == JsonTokenType.True);
                    bytes = sink.Count - before;
                    break;
            }
            if (frames.Count == 0)
            {
                result = bytes;
                continue;
            }
            var parent = frames[^1];
            frames[^1] = parent.IsObject
                ? parent with { Total = parent.Total + keys.Replace(parent.Pending, bytes) }
                : parent with { Total = parent.Total + (parent.Count > 0 ? 1 : 0) + bytes, Count = parent.Count + 1 };
        }
        return result;
    }

    private static Range Body(scoped in Utf8JsonReader reader)
    {
        var start = (int)reader.TokenStartIndex + 1;
        return start..(start + reader.ValueSpan.Length);
    }

    private static int StringBytes(ReadOnlySpan<byte> raw, Range body)
    {
        var bytes = 2;
        var units = new JsonStringUnits(raw[body]);
        char? high = null;
        while (units.MoveNext(out var unit))
        {
            if (high is { } pending)
            {
                high = null;
                if (char.IsLowSurrogate(unit))
                {
                    bytes += Escapes.Pair;
                    continue;
                }
                bytes += Escapes.Unit[pending];
            }
            if (char.IsHighSurrogate(unit))
                high = unit;
            else
                bytes += Escapes.Unit[unit];
        }
        if (high is { } last)
            bytes += Escapes.Unit[last];
        return bytes;
    }

    private readonly record struct Frame(bool IsObject, int KeysStart, int Total = 2, int Count = 0, int Pending = -1);

    private sealed class KeyTable
    {
        private readonly List<Key> _keys = [];
        private Dictionary<(int Depth, int Hash), int>? _heads;

        public int Count => _keys.Count;

        public int Find(ReadOnlySpan<byte> raw, int depth, int start, int count, Range body)
        {
            if (count == 0)
                return -1;
            if (count == 1)
                return SameText(raw[_keys[start].Body], raw[body]) ? start : -1;
            if (!_heads!.TryGetValue((depth, Hash(raw[body])), out var at))
                return -1;
            for (; at >= 0; at = _keys[at].Next)
            {
                if (SameText(raw[_keys[at].Body], raw[body]))
                    return at;
            }
            return -1;
        }

        public int Add(ReadOnlySpan<byte> raw, int depth, int start, int count, Range body)
        {
            var at = _keys.Count;
            if (count == 0)
            {
                _keys.Add(new Key(body, 0, 0, -1));
                return at;
            }
            _heads ??= [];
            if (count == 1)
            {
                var first = _keys[start] with { Hash = Hash(raw[_keys[start].Body]) };
                _keys[start] = first;
                _heads[(depth, first.Hash)] = start;
            }
            var hash = Hash(raw[body]);
            _keys.Add(new Key(body, hash, 0, _heads.TryGetValue((depth, hash), out var head) ? head : -1));
            _heads[(depth, hash)] = at;
            return at;
        }

        public int Replace(int at, int bytes)
        {
            var key = _keys[at];
            _keys[at] = key with { ValueBytes = bytes };
            return bytes - key.ValueBytes;
        }

        public void Close(int depth, int start)
        {
            if (_keys.Count - start > 1)
            {
                for (var i = start; i < _keys.Count; i++)
                    _heads!.Remove((depth, _keys[i].Hash));
            }
            _keys.RemoveRange(start, _keys.Count - start);
        }

        private static int Hash(ReadOnlySpan<byte> body)
        {
            var hash = new HashCode();
            var units = new JsonStringUnits(body);
            while (units.MoveNext(out var unit))
                hash.Add(unit);
            return hash.ToHashCode();
        }

        private static bool SameText(ReadOnlySpan<byte> left, ReadOnlySpan<byte> right)
        {
            var a = new JsonStringUnits(left);
            var b = new JsonStringUnits(right);
            while (true)
            {
                var more = a.MoveNext(out var x);
                if (more != b.MoveNext(out var y))
                    return false;
                if (!more)
                    return true;
                if (x != y)
                    return false;
            }
        }

        private readonly record struct Key(Range Body, int Hash, int ValueBytes, int Next);
    }

    private static class Escapes
    {
        public static readonly byte[] Unit = Units();

        public static readonly int Pair = Measure("\U00010000");

        private static byte[] Units()
        {
            var sink = new CountingSink();
            var writer = new JsJsonWriter(sink);
            var units = new byte[char.MaxValue + 1];
            for (var c = 0; c <= char.MaxValue; c++)
            {
                var before = sink.Count;
                writer.String(((char)c).ToString());
                units[c] = (byte)(sink.Count - before - 2);
            }
            return units;
        }

        private static int Measure(string text)
        {
            var sink = new CountingSink();
            var writer = new JsJsonWriter(sink);
            writer.String(text);
            return sink.Count - 2;
        }
    }

    private sealed class CountingSink : IBufferWriter<byte>
    {
        private readonly byte[] _scratch = new byte[64];

        public int Count { get; private set; }

        public void Advance(int count) => Count += count;

        public Memory<byte> GetMemory(int sizeHint = 0) => Scratch(sizeHint);

        public Span<byte> GetSpan(int sizeHint = 0) => Scratch(sizeHint);

        private byte[] Scratch(int sizeHint) => sizeHint <= _scratch.Length ? _scratch : new byte[sizeHint];
    }
}

internal ref struct JsonStringUnits(ReadOnlySpan<byte> body)
{
    private readonly ReadOnlySpan<byte> _body = body;
    private int _at;
    private char _low;

    public bool MoveNext(out char unit)
    {
        if (_low != '\0')
        {
            unit = _low;
            _low = '\0';
            return true;
        }
        if (_at >= _body.Length)
        {
            unit = '\0';
            return false;
        }
        if (_body[_at] == '\\')
        {
            unit = PwExtTextStats.Unescape(_body, ref _at);
            return true;
        }
        Rune.DecodeFromUtf8(_body[_at..], out var rune, out var consumed);
        _at += consumed;
        if (rune.IsBmp)
        {
            unit = (char)rune.Value;
            return true;
        }
        Span<char> pair = stackalloc char[2];
        rune.EncodeToUtf16(pair);
        unit = pair[0];
        _low = pair[1];
        return true;
    }
}
