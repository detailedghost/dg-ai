using System.Globalization;
using System.Text;
using System.Text.Json;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

internal readonly record struct PwExtTextStats(int Length, int Utf8Bytes, bool WellFormed, bool Blank)
{
    public static PwExtTextStats Of(string text) =>
        new(text.Length, PwExtScan.Utf8Bytes(text), JsText.IsWellFormed(text), JsText.IsBlank(text));

    public static PwExtTextStats OfJsonString(ReadOnlySpan<byte> body)
    {
        var length = 0;
        var bytes = 0;
        var wellFormed = true;
        var blank = true;
        var at = 0;
        while (at < body.Length)
        {
            if (body[at] == '\\')
            {
                var unit = Unescape(body, ref at);
                if (char.IsHighSurrogate(unit) && at < body.Length && body[at] == '\\' && body.Length - at >= 6 && body[at + 1] == 'u')
                {
                    var next = at;
                    if (char.IsLowSurrogate(Unescape(body, ref next)))
                    {
                        at = next;
                        length += 2;
                        bytes += 4;
                        blank = false;
                        continue;
                    }
                }
                length++;
                if (char.IsSurrogate(unit))
                {
                    bytes += 3;
                    wellFormed = false;
                    blank = false;
                    continue;
                }
                bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
                blank &= JsWhiteSpace.Is(unit);
                continue;
            }
            Rune.DecodeFromUtf8(body[at..], out var rune, out var consumed);
            at += consumed;
            length += rune.Utf16SequenceLength;
            bytes += rune.Utf8SequenceLength;
            blank &= rune.IsBmp && JsWhiteSpace.Is((char)rune.Value);
        }
        return new PwExtTextStats(length, bytes, wellFormed, blank);
    }

    internal static char Unescape(ReadOnlySpan<byte> body, ref int at)
    {
        var escape = body[at + 1];
        at += 2;
        switch (escape)
        {
            case (byte)'b':
                return '\b';
            case (byte)'f':
                return '\f';
            case (byte)'n':
                return '\n';
            case (byte)'r':
                return '\r';
            case (byte)'t':
                return '\t';
            case (byte)'u':
                var unit = 0;
                foreach (var digit in body.Slice(at, 4))
                    unit = (unit << 4) | (digit <= '9' ? digit - '0' : (digit | 0x20) - 'a' + 10);
                at += 4;
                return (char)unit;
            default:
                return (char)escape;
        }
    }
}

internal readonly ref struct PwExtField
{
    private readonly JsValue? _tree;
    private readonly ReadOnlySpan<byte> _raw;
    private readonly bool _isRaw;

    public PwExtField(JsValue? tree) => _tree = tree;

    public PwExtField(ReadOnlySpan<byte> raw)
    {
        _raw = raw;
        _isRaw = true;
    }

    public bool Exists => _isRaw || _tree is not null;

    public JsKind? Kind =>
        _isRaw
            ? _raw[0] switch
            {
                (byte)'"' => JsKind.String,
                (byte)'{' => JsKind.Object,
                (byte)'[' => JsKind.Array,
                (byte)'t' or (byte)'f' => JsKind.Boolean,
                (byte)'n' => JsKind.Null,
                _ => JsKind.Number,
            }
            : _tree?.Kind;

    public bool IsString => Kind == JsKind.String;

    public bool IsBoolean => Kind == JsKind.Boolean;

    /// <summary>The escaped body of a raw string member; empty for a tree value.</summary>
    public ReadOnlySpan<byte> RawStringBody => _isRaw && IsString ? _raw[1..^1] : default;

    public bool IsRaw => _isRaw;

    public bool IsTrue => _isRaw ? _raw.SequenceEqual("true"u8) : PwExtScan.IsTrue(_tree);

    public double Number => _isRaw ? double.Parse(_raw, NumberStyles.Float, CultureInfo.InvariantCulture) : _tree!.AsNumber();

    public bool IsSafeInteger => Kind == JsKind.Number && PwExtScan.IsSafeInteger(Number);

    public bool IsFiniteNumber => Kind == JsKind.Number && double.IsFinite(Number);

    /// <summary>The parsed value; only for members that carry no payload.</summary>
    public JsValue? Value => _isRaw ? (JsJson.TryParse(_raw, out var value) ? value : null) : _tree;

    public string Text => _isRaw ? Value!.AsString() : _tree!.AsString();

    public bool Is(string literal) =>
        IsString && (_isRaw ? _raw.Length <= literal.Length * 6 + 2 && Text == literal : _tree!.AsString() == literal);

    public int StringifiedBytes() => _isRaw ? PwExtStringify.ByteCount(_raw) : JsJson.ByteCount(_tree!);

    public PwExtItems EnumerateItems() => _isRaw ? new PwExtItems(_raw) : new PwExtItems(_tree!);

    public PwExtTextStats Stats() => _isRaw ? PwExtTextStats.OfJsonString(_raw[1..^1]) : PwExtTextStats.Of(_tree!.AsString());

    public int ItemCount(int limit)
    {
        if (!_isRaw)
            return _tree!.Items.Count;
        var reader = PwExtJson.Reader(_raw);
        reader.Read();
        var count = 0;
        while (count <= limit && reader.Read() && reader.TokenType != JsonTokenType.EndArray)
        {
            reader.Skip();
            count++;
        }
        return count;
    }

    public PwExtField Item(int index)
    {
        if (!_isRaw)
            return new PwExtField(_tree!.Items[index]);
        var reader = PwExtJson.Reader(_raw);
        reader.Read();
        for (var i = 0; reader.Read() && reader.TokenType != JsonTokenType.EndArray; i++)
        {
            var start = (int)reader.TokenStartIndex;
            reader.Skip();
            if (i == index)
                return new PwExtField(_raw[start..(int)reader.BytesConsumed]);
        }
        return default;
    }

    public RequestFields Fields(bool rest) => _isRaw ? RequestFields.Read(_raw, rest) : new RequestFields(_tree!, rest);
}

internal ref struct PwExtItems
{
    private readonly JsValue? _tree;
    private readonly ReadOnlySpan<byte> _raw;
    private Utf8JsonReader _reader;
    private int _index;

    public PwExtItems(JsValue tree)
    {
        _tree = tree;
        _index = -1;
    }

    public PwExtItems(ReadOnlySpan<byte> raw)
    {
        _raw = raw;
        _reader = PwExtJson.Reader(raw);
        _reader.Read();
    }

    public PwExtField Current { get; private set; }

    public readonly PwExtItems GetEnumerator() => this;

    public bool MoveNext()
    {
        if (_tree is not null)
        {
            if (++_index >= _tree.Items.Count)
                return false;
            Current = new PwExtField(_tree.Items[_index]);
            return true;
        }
        if (!_reader.Read() || _reader.TokenType == JsonTokenType.EndArray)
            return false;
        var start = (int)_reader.TokenStartIndex;
        _reader.Skip();
        Current = new PwExtField(_raw[start..(int)_reader.BytesConsumed]);
        return true;
    }
}

internal static class PwExtJson
{
    public const int MaxDepth = 4096;

    public static Utf8JsonReader Reader(ReadOnlySpan<byte> json) => new(json, new JsonReaderOptions { MaxDepth = MaxDepth });

    public static bool IsValid(ReadOnlySpan<byte> json)
    {
        if (json.StartsWith("﻿"u8))
            return false;
        var reader = Reader(json);
        try
        {
            if (!reader.Read())
                return false;
            reader.Skip();
            return !reader.Read();
        }
        catch (JsonException)
        {
            return false;
        }
    }
}
